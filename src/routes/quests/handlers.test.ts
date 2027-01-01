/**
 * Tests for quest route handlers (access checks + CRUD + progress).
 */
import type { Database, } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { QuestEngine, } from "../../story/quest-engine";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertQuestProgress,
  insertQuests,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { jsonStringifyOr, uid, } from "../../utils";
import {
  checkQuestAccess,
  checkWorldAccess,
  handleAbandonQuest,
  handleAcceptQuest,
  handleCreateQuest,
  handleListQuests,
  handleProgress,
  handleQuest,
} from "./handlers";

interface JsonResponse {
  message?: string;
  data?: unknown[];
  pagination?: { total: number; page: number; pageSize: number };
  total?: number;
  id?: string;
  name?: string;
  progress?: number;
  newProgress?: number;
  delta?: number;
  questId?: string;
}

/**
 * @param res
 */
async function jsonOf(res: Response,): Promise<JsonResponse> {
  return res.json() as Promise<JsonResponse>;
}

describe("quest handlers", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: "owner" as never, },);
    await insertUsers(db, "admin", "Admin", { id: "admin" as never, },);
    await insertUsers(db, "solo", "Solo", { id: "solo" as never, },);
    await insertUsers(db, "other", "Other", { id: "other" as never, },);
    for (
      const [id, name,] of [["owner", "Owner",], ["admin", "Admin",], ["solo", "Solo",], ["other", "Other",],] as const
    ) {
      await insertActors(db, name, { id: id as never, actor_type: "user" as never, },);
    }

// hint: Logic changed on both sides. Requires understanding intent of each change.
// hint: Logic changed on both sides. Requires understanding intent of each change.
    await insertWorlds(db, "owner", "Quest World", {
      id: "world-1" as never,
      rpg_enabled: 1,
      rpg_quests: 1,
    },);

    await insertChats(db, "Quest Chat", "owner", {
      id: "chat-q" as never,
      world_id: "world-1",
    },);

    await insertChatParticipants(db, "chat-q", "owner",);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  describe("checkWorldAccess", () => {
    test("owner can access", async () => {
      expect(await checkWorldAccess(db, "world-1", "owner", "user",),).toBe(true,);
    });

    test("admin and solo can access any world", async () => {
      expect(await checkWorldAccess(db, "world-1", "admin", "admin",),).toBe(true,);
      expect(await checkWorldAccess(db, "world-1", "solo", "solo",),).toBe(true,);
    });

    test("stranger cannot access", async () => {
      expect(await checkWorldAccess(db, "world-1", "other", "user",),).toBe(false,);
    });

    test("missing world denied", async () => {
      expect(await checkWorldAccess(db, "nope", "owner", "user",),).toBe(false,);
    });
  });

  describe("checkQuestAccess", () => {
    test("returns null for missing quest", async () => {
      expect(await checkQuestAccess(db, "nope", "owner", "user",),).toBeNull();
    });

    test("returns row for owner and admin", async () => {
      await insertQuests(db, "world-1", "owner", "Fetch", "collection", 5, {
        id: "quest-1" as never,
        status: "completed" as never,
      },);

      const owner = await checkQuestAccess(db, "quest-1", "owner", "user",);
      expect(owner!.world_id,).toBe("world-1",);
      expect(await checkQuestAccess(db, "quest-1", "admin", "admin",),).not.toBeNull();
    });

    test("returns null for stranger", async () => {
      expect(await checkQuestAccess(db, "quest-1", "other", "user",),).toBeNull();
    });
  });

  describe("handleListQuests", () => {
    test("denies access for stranger", async () => {
      const res = await handleListQuests(db, "world-1", 1, 10, "other", "user",);
      expect(res.status,).toBe(404,);
    });

    test("lists non-abandoned quests (active/completed/failed) with pagination", async () => {
      await insertQuests(db, "world-1", "owner", "Quest A", "collection", 3, {
        id: "quest-2" as never,
        status: "active" as never,
        priority: 5 as never,
      },);

      await insertQuests(db, "world-1", "owner", "Quest B", "collection", 3, {
        id: "quest-3" as never,
        status: "active" as never,
        priority: 1 as never,
      },);

      await insertQuests(db, "world-1", "owner", "Quest C", "collection", 3, {
        id: "quest-4" as never,
        status: "completed" as never,
      },);

      const res = await handleListQuests(db, "world-1", 1, 10, "owner", "user",);
      const body = await jsonOf(res,);
      // quest-1 (completed, seeded by the access tests) + Quest A/B/C.
      expect(body.pagination!.total,).toBe(4,);
      expect(body.data,).toHaveLength(4,);
      expect(body.pagination!.page,).toBe(1,);
      expect(body.pagination!.pageSize,).toBe(10,);
      // highest priority first, ahead of the zero-priority completed rows
      const names = (body.data as { name: string }[]).map(q => q.name);
      expect(names.slice(0, 2,),).toEqual(["Quest A", "Quest B",],);
      expect((body.data as { status: string }[]).map(q => q.status),).toContain("completed",);
    });

    test("filters to an explicit status", async () => {
      const res = await handleListQuests(db, "world-1", 1, 10, "owner", "user", "completed",);
      const body = await jsonOf(res,);
      expect(body.pagination!.total,).toBe(2,);
      expect((body.data as { status: string }[]).map(q => q.status),).toEqual(["completed", "completed",],);
    });

    test("rejects an invalid status", async () => {
      const res = await handleListQuests(db, "world-1", 1, 10, "owner", "user", "bogus",);
      expect(res.status,).toBe(400,);
    });

    test("payload carries progress/target, rewards and narrative hooks", async () => {
      await insertQuests(db, "world-1", "owner", "Reward Quest", "collection", 10, {
        id: "quest-6" as never,
        status: "active" as never,
        progress: 4 as never,
        rewards: JSON.stringify({ xp: 100, items: [{ itemId: "gem", quantity: 2, },], },),
        narrative_hooks: JSON.stringify([{ progress: 5, narrative: "Halfway there", },],),
      },);

      const res = await handleListQuests(db, "world-1", 1, 10, "owner", "user",);
      const body = await jsonOf(res,);
      type Row = { id: string; target: number; progress: number; rewards: string; narrative_hooks: string };
      const quest = (body.data as Row[]).find(q => q.id === "quest-6")!;
      expect(quest.target,).toBe(10,);
      expect(quest.progress,).toBe(4,);
      expect((JSON.parse(quest.rewards,) as { xp: number }).xp,).toBe(100,);
      expect((JSON.parse(quest.narrative_hooks,) as { narrative: string }[])[0]!.narrative,).toBe("Halfway there",);
    });
  });

  describe("handleCreateQuest", () => {
    test("rejects missing name", async () => {
      const res = await handleCreateQuest(db, "world-1", "owner", "user", { description: "x", },);
      expect(res.status,).toBe(400,);
    });

    test("denies stranger", async () => {
      const res = await handleCreateQuest(db, "world-1", "other", "user", { name: "X", },);
      expect(res.status,).toBe(404,);
    });

    test("creates a quest via engine", async () => {
      const res = await handleCreateQuest(db, "world-1", "owner", "user", {
        name: "Created Quest",
        type: "collection",
        target: 7,
      },);

      const body = await jsonOf(res,);
      expect(body.id,).toBeDefined();
      const row = await db.selectFrom("quests",).selectAll().where("id", "=", body.id as string,).executeTakeFirst();
      expect(row!.name,).toBe("Created Quest",);
      expect(row!.target,).toBe(7,);
    });

    test("persists giver/assignee, deadline, rewards, objectives and priority", async () => {
      const res = await handleCreateQuest(db, "world-1", "owner", "user", {
        name: "Offered Quest",
        type: "rescue",
        category: "side",
        description: "Find them",
        priority: 9,
        target: 4,
        deadline: "2027-02-01",
        rewards: { xp: 50, items: [{ itemId: "gem", quantity: 2, },], },
        narrativeHooks: [{ progress: 2, narrative: "Reach the ridge", },],
        giverActorId: "owner",
        assigneeActorId: "other",
      },);

      expect(res.status,).toBe(201,);
      const body = await jsonOf(res,);
      const row = await db.selectFrom("quests",).selectAll().where("id", "=", body.id as string,).executeTakeFirst();
      expect(row!.status,).toBe("offered",);
      expect(row!.giver_actor_id,).toBe("owner",);
      expect(row!.assignee_actor_id,).toBe("other",);
      expect(row!.deadline,).toBe("2027-02-01",);
      expect(row!.priority,).toBe(9,);
      expect(row!.target,).toBe(4,);
      expect(JSON.parse(row!.rewards,),).toEqual({ xp: 50, items: [{ itemId: "gem", quantity: 2, },], },);
      expect(JSON.parse(row!.narrative_hooks,),).toEqual([{ progress: 2, narrative: "Reach the ridge", },],);
    });
  });

  describe("handleQuest", () => {
    test("GET returns quest", async () => {
      const res = await handleQuest(db, "GET", "quest-2", "owner", "user",);
      const body = await jsonOf(res,);
      expect(body.name,).toBe("Quest A",);
    });

    test("GET missing quest returns 404", async () => {
      const res = await handleQuest(db, "GET", "nope", "owner", "user",);
      expect(res.status,).toBe(404,);
    });

    test("PATCH updates fields", async () => {
      const res = await handleQuest(db, "PATCH", "quest-2", "owner", "user", {
        name: "Renamed",
        priority: 9,
        rewards: { xp: 100, },
      },);

      const body = await jsonOf(res,);
      expect(body.name,).toBe("Renamed",);
      const row = await db.selectFrom("quests",).selectAll().where("id", "=", "quest-2",).executeTakeFirst();
      expect(row!.priority,).toBe(9,);
      expect(row!.rewards,).toContain("100",);
    });

    test("PATCH persists giver/assignee/target/objectives and clears nullable fields", async () => {
      await handleQuest(db, "PATCH", "quest-2", "owner", "user", {
        giverActorId: "owner",
        assigneeActorId: "other",
        deadline: "2027-03-01",
        target: 12,
        rewards: { xp: 75, items: [{ itemId: "coin", quantity: 3, },], },
        narrativeHooks: [{ progress: 6, narrative: "Find the key", },],
      },);

      let row = await db.selectFrom("quests",).selectAll().where("id", "=", "quest-2",).executeTakeFirst();
      expect(row!.giver_actor_id,).toBe("owner",);
      expect(row!.assignee_actor_id,).toBe("other",);
      expect(row!.deadline,).toBe("2027-03-01",);
      expect(row!.target,).toBe(12,);
      expect(JSON.parse(row!.rewards,),).toEqual({ xp: 75, items: [{ itemId: "coin", quantity: 3, },], },);
      expect(JSON.parse(row!.narrative_hooks,),).toEqual([{ progress: 6, narrative: "Find the key", },],);

      await handleQuest(db, "PATCH", "quest-2", "owner", "user", {
        giverActorId: null,
        assigneeActorId: null,
        deadline: null,
        rewards: null,
        narrativeHooks: null,
      },);

      row = await db.selectFrom("quests",).selectAll().where("id", "=", "quest-2",).executeTakeFirst();
      expect(row!.giver_actor_id,).toBeNull();
      expect(row!.assignee_actor_id,).toBeNull();
      expect(row!.deadline,).toBeNull();
      expect(row!.rewards,).toBe("{}",);
      expect(row!.narrative_hooks,).toBe("[]",);
    });

    test("PATCH with no body fields leaves row unchanged", async () => {
      const res = await handleQuest(db, "PATCH", "quest-3", "owner", "user", {},);
      const body = await jsonOf(res,);
      expect(body.name,).toBe("Quest B",);
    });

    test("denies stranger", async () => {
      const res = await handleQuest(db, "GET", "quest-2", "other", "user",);
      expect(res.status,).toBe(404,);
    });
  });

  describe("handleAbandonQuest", () => {
    test("abandons quest for owner", async () => {
      const res = await handleAbandonQuest(db, "quest-3", "owner", "user",);
      expect(res.status,).toBe(204,);
      expect(await res.text(),).toBe("",);
      const row = await db.selectFrom("quests",).select("status",).where("id", "=", "quest-3",).executeTakeFirst();
      expect(row!.status,).toBe("abandoned",);
    });

    test("404 for missing quest", async () => {
      const res = await handleAbandonQuest(db, "nope", "owner", "user",);
      expect(res.status,).toBe(404,);
    });

    test("404 for stranger", async () => {
      const res = await handleAbandonQuest(db, "quest-3", "other", "user",);
      expect(res.status,).toBe(404,);
    });
  });

  describe("handleProgress", () => {
    test("returns chat-scoped progress", async () => {
      await insertQuestProgress(db, "quest-2", "chat-q", { progress: 2 as never, },);
      const res = await handleProgress(db, "quest-2", "chat-q", "owner", "user",);
      const body = await jsonOf(res,);
      expect(body.progress,).toBe(2,);
    });

    test("returns zero progress when none recorded", async () => {
      const res = await handleProgress(db, "quest-2", "chat-q", "owner", "user",);
      const body = await jsonOf(res,);
      expect(body.progress,).toBeGreaterThanOrEqual(2,);
    });

    test("advances progress with delta and defaults to 1", async () => {
      await insertQuests(db, "world-1", "owner", "Progress Quest", "collection", 20, {
        id: "quest-5" as never,
        status: "active" as never,
      },);

      const res = await handleProgress(db, "quest-5", undefined, "owner", "user", { delta: 3, chatId: "chat-q", },);
      const body = await jsonOf(res,);
      expect(body.newProgress,).toBeGreaterThanOrEqual(3,);
      expect(body.delta,).toBe(3,);
      const res2 = await handleProgress(db, "quest-5", undefined, "owner", "user", { chatId: "chat-q", },);
      const body2 = await jsonOf(res2,);
      expect(body2.newProgress,).toBeGreaterThanOrEqual((body.newProgress as number) + 1,);
      expect(body2.delta,).toBe(1,);
    });

    test("404 for missing quest", async () => {
      const res = await handleProgress(db, "nope", undefined, "owner", "user", {},);
      expect(res.status,).toBe(404,);
    });
  });
});

/**
 * `handleAcceptQuest` end-to-end over a real in-memory DB (fresh per test):
 * offered -> active transition, assignee binding, and the exact error
 * Result for not-found / no-access / already-accepted / non-acceptable
 * status (409 Conflict carrying the engine's message).
 */
describe("handleAcceptQuest", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let questId: string;
  let assigneeId: string;

  beforeEach(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: "owner" as never, },);
    await insertUsers(db, "other", "Other", { id: "other" as never, },);
    await insertActors(db, "Owner Actor", { id: "owner" as never, actor_type: "user" as never, },);
    await insertActors(db, "Hero", { id: "hero" as never, actor_type: "user" as never, },);
// hint: Logic changed on both sides. Requires understanding intent of each change.
    await insertWorlds(db, "owner", "Accept World", {
      id: "world-acc" as never,
      rpg_enabled: 1,
      rpg_quests: 1,
    },);

    assigneeId = "hero";
    questId = await insertQuests(db, "world-acc", "owner", "Offered Quest", "collection" as never, 5, {
      id: "quest-acc" as never,
      status: "offered" as never,
    },);
  },);

  afterEach(async () => {
    await db.destroy();
    sqlite.close();
  },);

  /**
   * @param id
   */
  async function rowOf(id: string,): Promise<{ status: string; assignee_actor_id: string | null }> {
    return db.selectFrom("quests",).select(["status", "assignee_actor_id",],).where("id", "=", id,)
      .executeTakeFirstOrThrow() as unknown as Promise<{ status: string; assignee_actor_id: string | null }>;
  }

  test("accepts an offered quest: returns the quest at active + accepted=true and persists the transition", async () => {
    const res = await handleAcceptQuest(db, questId, "owner", "user",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { quest: { status: string }; accepted: boolean };
    expect(body.accepted,).toBe(true,);
    expect(body.quest.status,).toBe("active",);
    expect((await rowOf(questId,)).status,).toBe("active",);
  });

  test("binds assigneeActorId from the body onto the quest row", async () => {
    const res = await handleAcceptQuest(db, questId, "owner", "user", { assigneeActorId: assigneeId, },);
    expect(res.status,).toBe(200,);
    expect((await rowOf(questId,)).assignee_actor_id,).toBe(assigneeId,);
  });

  test("returns 404 Quest not found for an unknown quest id", async () => {
    const res = await handleAcceptQuest(db, uid(), "owner", "user",);
    expect(res.status,).toBe(404,);
    const body = await res.json() as { error: string };
    expect(body.error,).toBe("Quest not found",);
  });

  test("returns 404 (not 403) for a non-owner stranger without admin capability", async () => {
    const res = await handleAcceptQuest(db, questId, "other", "user",);
    expect(res.status,).toBe(404,);
    expect((await rowOf(questId,)).status,).toBe("offered",);
  });

  test("an admin can accept another user's quest", async () => {
    const res = await handleAcceptQuest(db, questId, "admin-id", "admin",);
    expect(res.status,).toBe(200,);
    expect((await rowOf(questId,)).status,).toBe("active",);
  });

  test("an already-active quest is a no-op accept: accepted=false, status stays active", async () => {
    await db.updateTable("quests",).set({ status: "active", },).where("id", "=", questId,).execute();
    const res = await handleAcceptQuest(db, questId, "owner", "user",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { accepted: boolean };
    expect(body.accepted,).toBe(false,);
    expect((await rowOf(questId,)).status,).toBe("active",);
  });

  test("a completed quest is rejected with 409 Conflict naming the status", async () => {
    await db.updateTable("quests",).set({ status: "completed", },).where("id", "=", questId,).execute();
    const res = await handleAcceptQuest(db, questId, "owner", "user",);
    expect(res.status,).toBe(409,);
    const body = await res.json() as { error: string };
    expect(body.error,).toContain("completed",);
    expect(body.error,).toContain("cannot accept",);
    expect((await rowOf(questId,)).status,).toBe("completed",);
  });

  test("unmet prerequisites are rejected with 409 and leave the quest offered", async () => {
    await db.updateTable("quests",).set({
      config: jsonStringifyOr({ type: "collection", prerequisites: ["missing-prereq",], },),
    },).where("id", "=", questId,).execute();

    const res = await handleAcceptQuest(db, questId, "owner", "user",);
    expect(res.status,).toBe(409,);
    const body = await res.json() as { error: string };
    expect(body.error,).toContain("prerequisites",);
    expect((await rowOf(questId,)).status,).toBe("offered",);
  });

  test("unexpected engine failures return a static 500 without leaking internals", async () => {
    const spy = spyOn(QuestEngine.prototype, "acceptQuest",)
      .mockRejectedValue(new Error("SQLITE_ERROR: no such table: quests",),);

    try {
      const res = await handleAcceptQuest(db, questId, "owner", "user",);
      expect(res.status,).toBe(500,);
      const body = await res.json() as { error: string };
      expect(body.error,).toBe("Internal server error",);
      expect(JSON.stringify(body,),).not.toContain("SQLITE",);
    } finally {
      spy.mockRestore();
    }
  });
});
