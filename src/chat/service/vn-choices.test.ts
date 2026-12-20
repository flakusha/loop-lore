/**
 * Tests for VN choice card service (C7 Phase 4).
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertUsers,
  insertVnChoices,
} from "../../test-utils/insert-helpers";
import { dismissVnChoice, listVnChoices, selectVnChoice, } from "./vn-choices";
import { createCustomVnChoice, } from "./vn-choices-custom";

describe("VN choice card service (C7 Phase 4)", () => {
  let db: Kysely<DB>;
  let ownerId: string;
  let chatId: string;
  const missingChatId = "missing-chat";
  const missingChoiceId = "missing-choice";

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    ownerId = crypto.randomUUID();
    chatId = crypto.randomUUID();

    await insertUsers(db, "owner", "Owner", { id: ownerId, } as never,);
    await insertActors(db, "Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);

    // Direct insert so we control the ID (insertChats ignores opts.id)
    await db.insertInto("chats",).values({
      id: chatId,
      name: "VN Chat",
      type: "direct" as const,
      mode: "group" as const,
      created_by: ownerId,
    },).execute();

    // Scene 0 — two available choices
    await db.insertInto("vn_choices",).values({
      id: "choice-forest",
      chat_id: chatId,
      scene_index: 0,
      label: "Enter the Forest",
      description: "A dark and mysterious forest awaits.",
      consequences: JSON.stringify({ location: "forest-path", },),
      relationship_impact: JSON.stringify({},),
      mood_impact: JSON.stringify({},),
      unlock_conditions: JSON.stringify({},),
      status: "available",
      created_at: new Date().toISOString(),
    },).execute();

    await db.insertInto("vn_choices",).values({
      id: "choice-cave",
      chat_id: chatId,
      scene_index: 0,
      label: "Enter the Cave",
      description: "A damp and echoing cave.",
      consequences: JSON.stringify({},),
      relationship_impact: JSON.stringify({},),
      mood_impact: JSON.stringify({},),
      unlock_conditions: JSON.stringify({},),
      status: "available",
      created_at: new Date().toISOString(),
    },).execute();

    // Scene 1 — one selected + one available
    await db.insertInto("vn_choices",).values({
      id: "choice-tower-pre",
      chat_id: chatId,
      scene_index: 1,
      label: "Already chosen",
      description: null,
      consequences: JSON.stringify({},),
      relationship_impact: JSON.stringify({},),
      mood_impact: JSON.stringify({},),
      unlock_conditions: JSON.stringify({},),
      status: "selected",
      selected_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    },).execute();

    await db.insertInto("vn_choices",).values({
      id: "choice-tower-avail",
      chat_id: chatId,
      scene_index: 1,
      label: "Climb the Tower",
      description: "A tall tower beckons.",
      consequences: JSON.stringify({},),
      relationship_impact: JSON.stringify({},),
      mood_impact: JSON.stringify({},),
      unlock_conditions: JSON.stringify({},),
      status: "available",
      created_at: new Date().toISOString(),
    },).execute();
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  describe("listVnChoices", () => {
    test("returns available choices for scene 0", async () => {
      const result = await listVnChoices(db, { chatId, sceneIndex: 0, },);

      if ("code" in result) {
        throw new Error(`Unexpected error: ${result.code}`,);
      }

      expect(result.ok,).toBe(true,);
      expect(result.choices,).toHaveLength(2,);
      expect(result.choices.every((c,) => c.selected === 0),).toBe(true,);
      expect(result.choices.map((c,) => c.label).sort((a, b,) => a.localeCompare(b,)),).toEqual([
        "Enter the Cave",
        "Enter the Forest",
      ],);
    });

    test("returns only available (not selected) choices for scene 1", async () => {
      const result = await listVnChoices(db, { chatId, sceneIndex: 1, },);

      if ("code" in result) {
        throw new Error(`Unexpected error: ${result.code}`,);
      }

      // Pre-selected choice (status=selected) is NOT returned by listVnChoices
      expect(result.choices,).toHaveLength(1,);
      expect(result.choices[0]!.id,).toBe("choice-tower-avail",);
      expect(result.choices[0]!.selected,).toBe(0,);
    });

    test("returns empty array for non-existent scene", async () => {
      const result = await listVnChoices(db, { chatId, sceneIndex: 999, },);

      if ("code" in result) {
        throw new Error(`Unexpected error: ${result.code}`,);
      }

      expect(result.choices,).toHaveLength(0,);
    });
  });

  describe("selectVnChoice", () => {
    test("marks choice as selected and returns consequences", async () => {
      const result = await selectVnChoice(db, { chatId, choiceId: "choice-cave", actingUserId: ownerId, },);

      if ("code" in result) {
        throw new Error(`Unexpected error: ${result.code}`,);
      }

      expect(result.ok,).toBe(true,);
      expect(result.choice.id,).toBe("choice-cave",);
      expect(result.choice.selected,).toBe(1,);
      expect(result.choice.selected_at,).toBeTruthy();
      expect(result.locationId,).toBeUndefined();
    });

    test("returns locationId when choice has location consequence", async () => {
      // Own chat: the cave pick above dismissed `choice-forest` as a sibling,
      // so the location-consequence leg needs a fresh pending row.
      const forestChatId = crypto.randomUUID();
      await db.insertInto("chats",).values({
        id: forestChatId,
        name: "Forest Chat",
        type: "direct" as const,
        mode: "group" as const,
        created_by: ownerId,
      },).execute();

      await db.insertInto("vn_choices",).values({
        id: "choice-forest-loc",
        chat_id: forestChatId,
        scene_index: 0,
        label: "Enter the Forest",
        description: null,
        consequences: JSON.stringify({ location: "forest-path", },),
        relationship_impact: JSON.stringify({},),
        mood_impact: JSON.stringify({},),
        unlock_conditions: JSON.stringify({},),
        status: "available",
        created_at: new Date().toISOString(),
      },).execute();

      const result = await selectVnChoice(db, {
        chatId: forestChatId,
        choiceId: "choice-forest-loc",
        actingUserId: ownerId,
      },);

      if ("code" in result) {
        throw new Error(`Unexpected error: ${result.code}`,);
      }

      expect(result.ok,).toBe(true,);
      expect(result.choice.id,).toBe("choice-forest-loc",);
      expect(result.locationId,).toBe("forest-path",);
    });

    test("returns not_found for non-existent choice", async () => {
      const result = await selectVnChoice(db, { chatId, choiceId: missingChoiceId, actingUserId: ownerId, },);

      expect(result,).toEqual({
        code: "not_found",
        message: "Choice not found",
      },);
    });

    test("returns not_found when choice belongs to different chat", async () => {
      const result = await selectVnChoice(db, {
        chatId: missingChatId,
        choiceId: "choice-cave",
        actingUserId: ownerId,
      },);

      expect(result,).toEqual({
        code: "not_found",
        message: "Choice not found",
      },);
    });
  });

  describe("dismissVnChoice", () => {
    // Own chat + own choice so a dismissal never mutates rows the suites above
    // assert on (they share one seeded DB via beforeAll).
    let dismissChatId: string;

    beforeAll(async () => {
      dismissChatId = crypto.randomUUID();
      await db.insertInto("chats",).values({
        id: dismissChatId,
        name: "Dismiss Chat",
        type: "direct" as const,
        mode: "group" as const,
        created_by: ownerId,
      },).execute();

      await db.insertInto("vn_choices",).values({
        id: "choice-dismiss-me",
        chat_id: dismissChatId,
        scene_index: 0,
        label: "Ignore this",
        description: null,
        consequences: JSON.stringify({},),
        relationship_impact: JSON.stringify({},),
        mood_impact: JSON.stringify({},),
        unlock_conditions: JSON.stringify({},),
        status: "available",
        created_at: new Date().toISOString(),
      },).execute();
    },);

    /** Current `status` of a choice, read straight from the row. */
    async function statusOf(choiceId: string, chat: string = dismissChatId,): Promise<string | undefined> {
      const row = await db
        .selectFrom("vn_choices",)
        .select("status",)
        .where("id", "=", choiceId,)
        .where("chat_id", "=", chat,)
        .executeTakeFirst();

      return row?.status;
    }

    test("writes status=dismissed, so the choice stops blocking free sends", async () => {
      const result = await dismissVnChoice(db, {
        chatId: dismissChatId,
        choiceId: "choice-dismiss-me",
      },);

      expect(result,).toEqual({ ok: true, choiceId: "choice-dismiss-me", },);
      // A dismissed choice must fall out of the pending query the gate runs.
      expect(await statusOf("choice-dismiss-me",),).toBe("dismissed",);

      const listed = await listVnChoices(db, { chatId: dismissChatId, sceneIndex: 0, },);
      if ("code" in listed) { throw new Error(`Unexpected error: ${listed.code}`,); }
      expect(listed.choices,).toHaveLength(0,);
    });

    test("dismissing twice reports not_found the second time", async () => {
      const result = await dismissVnChoice(db, {
        chatId: dismissChatId,
        choiceId: "choice-dismiss-me",
      },);

      expect(result,).toEqual({
        code: "not_found",
        message: "Choice not found or already resolved",
      },);
    });

    test("an already-selected choice is not dismissable", async () => {
      // `choice-cave` was resolved by the selectVnChoice suite above.
      const result = await dismissVnChoice(db, { chatId, choiceId: "choice-cave", },);

      expect(result,).toEqual({
        code: "not_found",
        message: "Choice not found or already resolved",
      },);

      expect(await statusOf("choice-cave", chatId,),).toBe("selected",);
    });

    test("a choice from another chat reads as not_found and leaves the row alone", async () => {
      // `choice-tower-avail` was dismissed as a sibling of the cave pick;
      // dismissing it through the wrong chat must not change it there.
      const result = await dismissVnChoice(db, {
        chatId: missingChatId,
        choiceId: "choice-tower-avail",
      },);

      expect(result,).toEqual({
        code: "not_found",
        message: "Choice not found or already resolved",
      },);

      expect(await statusOf("choice-tower-avail", chatId,),).toBe("dismissed",);
    });
  });

  describe("pick resolves the pending set (FIX5)", () => {
    async function seedPendingChat(prefix: string,): Promise<string> {
      const chat = crypto.randomUUID();
      await db.insertInto("chats",).values({
        id: chat,
        name: prefix,
        type: "direct" as const,
        mode: "group" as const,
        created_by: ownerId,
      },).execute();

      const stamp = new Date().toISOString();
      for (const [id, scene,] of [[`${prefix}-a`, 0,], [`${prefix}-b`, 0,], [`${prefix}-c`, 2,],] as const) {
        await db.insertInto("vn_choices",).values({
          id,
          chat_id: chat,
          scene_index: scene,
          label: id,
          description: null,
          consequences: JSON.stringify({},),
          relationship_impact: JSON.stringify({},),
          mood_impact: JSON.stringify({},),
          unlock_conditions: JSON.stringify({},),
          status: "available",
          created_at: stamp,
        },).execute();
      }

      return chat;
    }

    async function statusIn(chat: string, id: string,): Promise<string | undefined> {
      const row = await db.selectFrom("vn_choices",).select("status",).where("id", "=", id,).where(
        "chat_id",
        "=",
        chat,
      ).executeTakeFirst();

      return row?.status;
    }

    test("selecting a generated choice dismisses all available siblings", async () => {
      const chat = await seedPendingChat("pickgen",);
      const result = await selectVnChoice(db, { chatId: chat, choiceId: "pickgen-a", actingUserId: ownerId, },);
      if ("code" in result) { throw new Error(`Unexpected error: ${result.code}`,); }
      expect(result.dismissedSiblings,).toBe(2,);
      expect(await statusIn(chat, "pickgen-a",),).toBe("selected",);
      expect(await statusIn(chat, "pickgen-b",),).toBe("dismissed",);
      expect(await statusIn(chat, "pickgen-c",),).toBe("dismissed",);
      const pending = await db.selectFrom("vn_choices",).select("id",).where("chat_id", "=", chat,).where(
        "status",
        "=",
        "available",
      ).execute();

      expect(pending,).toHaveLength(0,);
    });

    test("selecting a custom choice dismisses all available siblings", async () => {
      const chat = await seedPendingChat("pickcust",);
      const created = await createCustomVnChoice(db, { chatId: chat, sceneIndex: 0, freeText: "I sneak away", },);
      if ("code" in created) { throw new Error(`Unexpected error: ${created.code}`,); }
      const result = await selectVnChoice(db, { chatId: chat, choiceId: created.choice.id, actingUserId: ownerId, },);
      if ("code" in result) { throw new Error(`Unexpected error: ${result.code}`,); }
      expect(result.dismissedSiblings,).toBe(3,);
      expect(await statusIn(chat, "pickcust-a",),).toBe("dismissed",);
      expect(await statusIn(chat, "pickcust-b",),).toBe("dismissed",);
      expect(await statusIn(chat, "pickcust-c",),).toBe("dismissed",);
    });

    test("dismissing one choice leaves siblings available (dismiss path unchanged)", async () => {
      const chat = await seedPendingChat("pickskip",);
      const result = await dismissVnChoice(db, { chatId: chat, choiceId: "pickskip-a", },);
      expect(result,).toEqual({ ok: true, choiceId: "pickskip-a", },);
      expect(await statusIn(chat, "pickskip-b",),).toBe("available",);
      expect(await statusIn(chat, "pickskip-c",),).toBe("available",);
    });
  });
});

describe("selectVnChoice atomic write-back", () => {
  test("a failing relationship write rolls the mood write and history row back", async () => {
    const { db, } = await createTestDb();
    createLogger({ level: "error", },);

    const ownerId = await insertUsers(db, "owner-atomic", "Owner Atomic", {} as never,);
    const ownerActorId = await insertActors(db, "Owner Atomic", {
      actor_type: "user",
      user_id: ownerId,
      owner_id: ownerId,
    } as never,);

    const characterActorId = await insertActors(db, "Mira", {
      actor_type: "character",
    } as never,);

    const chatId = await insertChats(db, "VN chat atomic", ownerId, {
      type: "group",
      mode: "vn",
    } as never,);

    await insertChatParticipants(db, chatId, ownerActorId, {} as never,);
    await insertChatParticipants(db, chatId, characterActorId, {} as never,);

    const choiceId = await insertVnChoices(
      db,
      chatId,
      0,
      "Break the ledger",
      new Date().toISOString(),
      {
        relationship_impact: JSON.stringify({ standing: 10, },),
        mood_impact: JSON.stringify({ happiness: 20, },),
        status: "available" as never,
      },
    );

    // Force the relationship leg to fail after the mood leg has already run
    // inside the transaction: the missing table makes every relationship
    // query throw.
    await db.schema.dropTable("character_relationships",).execute();

    const result = await selectVnChoice(db, { chatId, choiceId, actingUserId: ownerId, },);

    if (!("ok" in result) || !result.ok) {
      throw new Error("selection should survive the write-back failure",);
    }

    expect(result.appliedAt,).toBeNull();

    // Observable state, not echoes: the mood write that ran before the
    // failure must be rolled back, and no history row may remain.
    const moodRows = await db.selectFrom("character_mood",).selectAll().execute();
    expect(moodRows,).toHaveLength(0,);
    const selectionRows = await db.selectFrom("vn_choice_selections",).selectAll().execute();
    expect(selectionRows,).toHaveLength(0,);

    // The selection itself survived the failed write-back.
    const choice = await db.selectFrom("vn_choices",).select("status",)
      .where("id", "=", choiceId,).executeTakeFirstOrThrow();

    expect(choice.status,).toBe("selected",);

    await db.destroy();
  });
});
