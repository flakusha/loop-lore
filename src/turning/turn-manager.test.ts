import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { MessageContentType, MessageRole, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertMessages, } from "../test-utils/insert-helpers";
import { TurnManager, } from "./turn-manager";
import { affectedRowCount, createInitialState, persistState, recordForcedSkip, } from "./turn-manager/state";

let db: Kysely<DB>;
const userId = "user-turn-1";
let chatSeq = 0;

/**
 * @param maxTurns
 * @param extra
 * @param extra.maxRegenerations
 */
async function makeChat(
  maxTurns?: number,
  extra?: { maxRegenerations?: number },
): Promise<{ chatId: string; tm: TurnManager }> {
  chatSeq++;
  const chatId = `chat-turn-${chatSeq}`;

  await db
    .insertInto("chats",)
    .values({
      id: chatId,
      name: `Turn Test ${chatSeq}`,
      type: "direct",
      mode: "direct",
      created_by: userId,
      max_turns: maxTurns ?? null,
    } as never,)
    .execute();

  await db
    .insertInto("chat_participants",)
    .values([
      { chat_id: chatId, actor_id: "actor-ai-1", role_in_chat: "member", talkativity: 5, },
      { chat_id: chatId, actor_id: "actor-ai-2", role_in_chat: "member", talkativity: 3, },
      { chat_id: chatId, actor_id: "actor-narrator", role_in_chat: "member", talkativity: 1, },
    ] as never,)
    .execute();

  const tm = new TurnManager({ db, chatId, ...extra, },);
  return { chatId, tm, };
}

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, } = await createTestDb());

  await db
    .insertInto("users",)
    .values({
      id: userId,
      username: "turner",
      display_name: "Turner",
      role: "solo",
      status: "active",
      settings: "{}",
    },)
    .execute();

  await db
    .insertInto("actors",)
    .values([
      {
        id: "actor-ai-1",
        actor_type: "character",
        display_name: "Alice",
        owner_id: userId,
        agent_type: "ai",
        settings: "{}",
        import_spec: "raw",
        data_source_format: "json",
        data_raw: null,
      },
      {
        id: "actor-ai-2",
        actor_type: "character",
        display_name: "Bob",
        owner_id: userId,
        agent_type: "ai",
        settings: "{}",
        import_spec: "raw",
        data_source_format: "json",
        data_raw: null,
      },
      {
        id: "actor-narrator",
        actor_type: "narrator",
        display_name: "Narrator",
        owner_id: userId,
        agent_type: "narrator",
        settings: "{}",
        import_spec: "raw",
        data_source_format: "json",
        data_raw: null,
      },
    ],)
    .execute();
},);

afterAll(() => {
  db.destroy();
},);

describe("TurnManager", () => {
  describe("constructor", () => {
    test("creates instance with defaults", () => {
      const tm = new TurnManager({ db, chatId: "any", },);
      expect(tm.currentTurn,).toBe(0,);
      expect(tm.isPaused,).toBe(true,);
      expect(tm.isComplete,).toBe(false,);
    });
  });

  describe("initialize()", () => {
    test("loads state from DB with fresh state", async () => {
      const { tm, } = await makeChat();
      await tm.initialize();

      expect(tm.currentTurn,).toBe(0,);
      expect(tm.isPaused,).toBe(false,);
      const snap = tm.stateSnapshot;
      expect(snap,).not.toBeNull();
      expect(snap!.turnOrder.length,).toBeGreaterThan(0,);
    });

    test("throws when chat does not exist", async () => {
      const tm = new TurnManager({ db, chatId: "nonexistent-chat", },);
      await expect(tm.initialize(),).rejects.toThrow("Chat nonexistent-chat not found",);
    });
  });

  describe("selectNextActor()", () => {
    test("returns an actor ID after initialization", async () => {
      const { tm, } = await makeChat();
      await tm.initialize();
      const selected = await tm.selectNextActor();
      expect(selected,).toBeTruthy();
      expect(typeof selected,).toBe("string",);
    });

    test("advances currentTurn on each call", async () => {
      const { tm, } = await makeChat();
      await tm.initialize();
      expect(tm.currentTurn,).toBe(0,);
      await tm.selectNextActor();
      expect(tm.currentTurn,).toBe(1,);
      await tm.selectNextActor();
      expect(tm.currentTurn,).toBe(2,);
    });

    test("throws when not initialized", async () => {
      const tm = new TurnManager({ db, chatId: "any", },);
      await expect(tm.selectNextActor(),).rejects.toThrow("TurnManager not initialized",);
    });

    test("never selects an actor impersonated in this chat", async () => {
      const { chatId, tm, } = await makeChat();
      await db
        .updateTable("chat_participants",)
        .set({ impersonate_actor_id: "actor-ai-1", },)
        .where("chat_id", "=", chatId,)
        .where("actor_id", "=", "actor-narrator",)
        .execute();

      await tm.initialize();
      const picked: (string | null)[] = [];
      for (let i = 0; i < 6; i++) {
        picked.push(await tm.selectNextActor(),);
      }

      expect(picked,).not.toContain("actor-ai-1",);
      expect(picked,).toContain("actor-ai-2",);
    });
  });

  describe("pause/resume", () => {
    test("pauses and resumes turn generation", async () => {
      const { tm, } = await makeChat();
      await tm.initialize();
      expect(tm.isPaused,).toBe(false,);
      await tm.pause();
      expect(tm.isPaused,).toBe(true,);
      await tm.resume();
      expect(tm.isPaused,).toBe(false,);
    });
  });

  describe("resetTurnCounter()", () => {
    test("resets turn counter and current actor", async () => {
      const { tm, } = await makeChat();
      await tm.initialize();
      await tm.selectNextActor();
      expect(tm.currentTurn,).toBe(1,);
      await tm.resetTurnCounter();
      expect(tm.currentTurn,).toBe(0,);
      expect(tm.stateSnapshot!.currentActorId,).toBeNull();
    });
  });

  describe("isComplete", () => {
    test("returns false when no maxTurns set", async () => {
      const { tm, } = await makeChat();
      await tm.initialize();
      expect(tm.isComplete,).toBe(false,);
    });

    test("returns true when currentTurn reaches maxTurns", async () => {
      const { tm, } = await makeChat(3,);
      await tm.initialize();
      await tm.selectNextActor();
      await tm.selectNextActor();
      await tm.selectNextActor();
      expect(tm.currentTurn,).toBe(3,);
      expect(tm.isComplete,).toBe(true,);
    });
  });

  describe("recordTurn()", () => {
    test("persists turn completion timestamp", async () => {
      const { chatId, tm, } = await makeChat();
      await tm.initialize();
      await tm.selectNextActor();
      await tm.recordTurn();
      expect(tm.stateSnapshot!.lastTurnCompletedAt,).toBeTruthy();

      const row = await db
        .selectFrom("chats",)
        .select("story_state",)
        .where("id", "=", chatId,)
        .executeTakeFirstOrThrow();

      const storyState = JSON.parse(row.story_state ?? "{}",) as { lastTurnCompletedAt?: string | null };
      expect(storyState.lastTurnCompletedAt,).toBe(tm.stateSnapshot!.lastTurnCompletedAt,);
    });

    test("decrements the active actor's initiative score by 1", async () => {
      const chatId = `chat-init-${++chatSeq}`;
      await db
        .insertInto("chats",)
        .values({
          id: chatId,
          name: "Initiative Test",
          type: "direct",
          mode: "direct",
          turn_strategy: "initiative",
          created_by: userId,
        } as never,)
        .execute();

      await db
        .insertInto("chat_participants",)
        .values({ chat_id: chatId, actor_id: "actor-ai-1", role_in_chat: "member", talkativity: 5, } as never,)
        .execute();

      await db
        .insertInto("group_initiatives",)
        .values(
          { chat_id: chatId, scene_id: "main", actor_id: "actor-ai-1", score: 3, },
        )
        .execute();

      const tm = new TurnManager({ db, chatId, },);
      await tm.initialize();
      const selected = await tm.selectNextActor();
      expect(selected,).toBe("actor-ai-1",);

      await tm.recordTurn();

      const row = await db
        .selectFrom("group_initiatives",)
        .select("score",)
        .where("chat_id", "=", chatId,)
        .where("scene_id", "=", "main",)
        .where("actor_id", "=", "actor-ai-1",)
        .executeTakeFirst();

      expect(row?.score,).toBe(2,);
    });

    test("initiative score never drops below zero", async () => {
      const chatId = `chat-init0-${++chatSeq}`;
      await db
        .insertInto("chats",)
        .values({
          id: chatId,
          name: "Initiative Floor",
          type: "direct",
          mode: "direct",
          turn_strategy: "initiative",
          created_by: userId,
        } as never,)
        .execute();

      await db
        .insertInto("chat_participants",)
        .values({ chat_id: chatId, actor_id: "actor-ai-1", role_in_chat: "member", talkativity: 5, } as never,)
        .execute();

      await db
        .insertInto("group_initiatives",)
        .values(
          { chat_id: chatId, scene_id: "main", actor_id: "actor-ai-1", score: 0, },
        )
        .execute();

      const tm = new TurnManager({ db, chatId, },);
      await tm.initialize();
      await tm.selectNextActor();
      await tm.recordTurn();

      const row = await db
        .selectFrom("group_initiatives",)
        .select("score",)
        .where("chat_id", "=", chatId,)
        .where("scene_id", "=", "main",)
        .where("actor_id", "=", "actor-ai-1",)
        .executeTakeFirst();

      expect(row?.score,).toBe(0,);
    });
  });

  describe("requestRegeneration()", () => {
    test("tracks regeneration attempt", async () => {
      const { tm, } = await makeChat();
      await tm.initialize();
      const result = await tm.requestRegeneration("turn-1", "low quality",);
      expect(result,).toBe(true,);
      expect(tm.stateSnapshot!.pendingRegeneration,).toEqual({
        turnId: "turn-1",
        attempt: 1,
        reason: "low quality",
      },);
    });

    test("returns false after maxRegenerations exceeded", async () => {
      const { tm, } = await makeChat(undefined, { maxRegenerations: 2, },);
      await tm.initialize();
      expect(await tm.requestRegeneration("t1", "bad",),).toBe(true,);
      expect(await tm.requestRegeneration("t1", "still bad",),).toBe(true,);
      expect(await tm.requestRegeneration("t1", "really bad",),).toBe(false,);
    });

    test("concurrent calls at attempt=max-1 grant only one regeneration", async () => {
      const { chatId, tm, } = await makeChat(undefined, { maxRegenerations: 2, },);
      await tm.initialize();
      // attempt = 1 = max - 1: exactly one more grant fits under the cap.
      expect(await tm.requestRegeneration("t1", "bad",),).toBe(true,);

      const rival = new TurnManager({ db, chatId, maxRegenerations: 2, },);
      await rival.initialize();
      const results = await Promise.all([
        tm.requestRegeneration("t2", "race a",),
        rival.requestRegeneration("t3", "race b",),
      ],);

      expect(results.filter(Boolean,),).toHaveLength(1,);

      const fresh = new TurnManager({ db, chatId, },);
      await fresh.initialize();
      expect(fresh.stateSnapshot!.pendingRegeneration?.attempt,).toBe(2,);
    });

    test("clearRegeneration resets pending", async () => {
      const { tm, } = await makeChat();
      await tm.initialize();
      await tm.requestRegeneration("t1", "test",);
      await tm.clearRegeneration();
      expect(tm.stateSnapshot!.pendingRegeneration,).toBeNull();
    });

    // Regression for BUG-turn-manager-lifecycle-requestregeneration-line-26-is-dead-c:
    // `persistState` re-reads the committed row and replaces `host.state`
    // before running the mutation, so the old pre-mutation was dead code —
    // and, when the write could not land, it left the in-memory state
    // claiming a regeneration that no row carried.
    test("does not claim a pending regeneration that was never persisted", async () => {
      // The chat row is gone (deleted after initialize), so `persistState`
      // has nothing to write.
      const tm = new TurnManager({ db, chatId: "chat-deleted", },);
      tm.state = createInitialState();

      await tm.requestRegeneration("turn-1", "low quality",);

      expect(tm.stateSnapshot!.pendingRegeneration,).toBeNull();
    });

    // The other lifecycle dispatchers carried the same dead pre-mutation:
    // with no chat row the write cannot land, so in-memory state must not
    // claim the change either.
    test("lifecycle helpers do not mutate state when the chat row is missing", async () => {
      const tm = new TurnManager({ db, chatId: "chat-deleted", },);
      const initial = {
        ...createInitialState(),
        currentTurn: 7,
        currentActorId: "actor-ai-1",
        isPaused: false,
        pendingRegeneration: { turnId: "t0", attempt: 1, reason: "test", },
      };

      tm.state = initial;

      await tm.clearRegeneration();
      await tm.pause();
      await tm.resume();
      await tm.resetTurnCounter();

      expect(tm.stateSnapshot,).toEqual(initial,);
    });
  });

  describe("refreshOrder()", () => {
    test("rebuilds turn order from DB", async () => {
      const { tm, } = await makeChat();
      await tm.initialize();
      await tm.resetTurnCounter();
      const beforeCount = tm.stateSnapshot!.turnOrder.length;
      await tm.refreshOrder();
      expect(tm.stateSnapshot!.turnOrder.length,).toBe(beforeCount,);
    });
  });

  describe("state persistence", () => {
    test("persistState rejects when story_state cannot be serialized", async () => {
      const { chatId, } = await makeChat();
      const tm = new TurnManager({ db, chatId, },);
      await tm.initialize();

      await expect(
        persistState(tm, (state,) => {
          (state as unknown as Record<string, unknown>).bad = 1n;
        },),
      ).rejects.toThrow(/failed to serialize story_state/,);
    });

    test("affectedRowCount reads numAffectedRows and numModifiedRows shapes", () => {
      expect(affectedRowCount({ numAffectedRows: 1n, },),).toBe(1,);
      expect(affectedRowCount({ numAffectedRows: 2, },),).toBe(2,);
      expect(affectedRowCount({ numModifiedRows: 3n, },),).toBe(3,);
      expect(affectedRowCount({ numModifiedRows: 4, },),).toBe(4,);
      expect(affectedRowCount({},),).toBe(0,);
      expect(affectedRowCount(null,),).toBe(0,);
    });

    test("persistState retries after a concurrent CAS winner and re-applies mutation", async () => {
      const { chatId, } = await makeChat();
      const tm = new TurnManager({ db, chatId, },);
      await tm.initialize();

      let calls = 0;
      await persistState(tm, async (state,) => {
        calls++;
        state.currentTurn = state.currentTurn + 1;
        if (calls === 1) {
          const rival = JSON.stringify({ ...createInitialState(), currentTurn: 10, },);
          await db
            .updateTable("chats",)
            .set({ story_state: rival, },)
            .where("id", "=", chatId,)
            .execute();
        }
      },);

      expect(calls,).toBe(2,);
      const row = await db
        .selectFrom("chats",)
        .select("story_state",)
        .where("id", "=", chatId,)
        .executeTakeFirstOrThrow();

      expect(JSON.parse(row.story_state ?? "{}",).currentTurn,).toBe(11,);
    });

    test("persists state across TurnManager instances", async () => {
      const { chatId, } = await makeChat();
      const tm1 = new TurnManager({ db, chatId, },);
      await tm1.initialize();
      await tm1.selectNextActor();
      await tm1.pause();

      const tm2 = new TurnManager({ db, chatId, },);
      await tm2.initialize();
      expect(tm2.isPaused,).toBe(true,);
      expect(tm2.currentTurn,).toBe(tm1.currentTurn,);
    });

    test("concurrent selectNextActor does not lose updates (BUG-turn-state blind RMW)", async () => {
      const { chatId, } = await makeChat();
      const tm1 = new TurnManager({ db, chatId, },);
      const tm2 = new TurnManager({ db, chatId, },);
      await tm1.initialize();
      await tm2.initialize();

      // Both instances read the same base state, then each advances. With
      // blind RMW one write would clobber the other (both end at 1). With
      // CAS+rebase, both increments survive (final state = 2).
      await Promise.all([tm1.selectNextActor(), tm2.selectNextActor(),],);

      // Fresh instance sees the merged result — neither increment was lost.
      const tm3 = new TurnManager({ db, chatId, },);
      await tm3.initialize();
      expect(tm3.currentTurn,).toBe(2,);

      // In-memory instances never over-increment (a retried closure would
      // double-advance); a stale instance may legitimately lag one behind
      // if it won the first CAS round — it must not exceed the merged total.
      expect(tm1.currentTurn,).toBeLessThanOrEqual(2,);
      expect(tm2.currentTurn,).toBeLessThanOrEqual(2,);
    });
  });
});

describe("skip cooldown (TASK-chat-feature-turn-talkativity-skip AC4)", () => {
  /** Persist a fresh turn_skip event (default created_at = now). */
  async function recordSkip(chatId: string, actorId: string,): Promise<void> {
    await insertMessages(
      db,
      chatId,
      actorId,
      MessageRole.System,
      "skips this beat (hold)",
      { content_type: MessageContentType.TurnSkip, },
    );
  }

  test("cooling actor is never re-selected while the slot keeps advancing", async () => {
    const { chatId, tm, } = await makeChat();
    await recordSkip(chatId, "actor-ai-1",);
    await tm.initialize();

    const first = await tm.selectNextActor();
    expect(first,).not.toBe("actor-ai-1",);
    expect(tm.currentTurn,).toBe(1,); // the slot is consumed despite the exclusion

    const second = await tm.selectNextActor();
    expect(second,).not.toBe("actor-ai-1",);
  });

  test("when every candidate is cooling selection falls back to the full set (no stall)", async () => {
    const { chatId, tm, } = await makeChat();
    for (const actorId of ["actor-ai-1", "actor-ai-2", "actor-narrator",]) {
      await recordSkip(chatId, actorId,);
    }

    await tm.initialize();

    const picked = await tm.selectNextActor();
    expect(picked,).not.toBeNull();
    expect(["actor-ai-1", "actor-ai-2", "actor-narrator",],).toContain(picked!,);
  });
});

describe("recordForcedSkip (auditable GM override)", () => {
  test("appends the forced-skip override to story_state via CAS persistence", async () => {
    const { chatId, tm, } = await makeChat();
    await tm.initialize();

    const first = {
      actorId: "actor-ai-1",
      byUserId: "user-gm-1",
      at: "2026-12-31T00:00:00.000Z",
      mode: "advance",
    } as const;

    const second = { ...first, actorId: "actor-ai-2", mode: "hold", } as const;

    await recordForcedSkip(db, chatId, first,);
    await recordForcedSkip(db, chatId, second,);

    const row = await db
      .selectFrom("chats",)
      .select("story_state",)
      .where("id", "=", chatId,)
      .executeTakeFirstOrThrow();

    expect(JSON.parse(row.story_state ?? "{}",).forcedSkips,).toEqual([first, second,],);
  });
});
