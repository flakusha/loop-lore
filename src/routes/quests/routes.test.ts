// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Quest route tests — world quest list/create, quest get/update/abandon,
 * and quest progress lookup.
 *
 * Mounts questsRoutes behind the same derive-auth harness as stats.test.ts
 * over a real in-memory DB. Covers success round-trips, Elysia validation
 * failures (422), and not-found paths (404) for missing rows, foreign
 * owners, and unauthenticated callers.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertQuestProgress,
  insertQuests,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { questsRoutes, } from "./index";

const WORLD_ID = "11111111-1111-4111-8111-111111111111";
const QUEST_ID = "44444444-4444-4444-8444-444444444444";
const DOOMED_ID = "66666666-6666-4666-8666-666666666666";
const CHAT_ID = "55555555-5555-4555-8555-555555555555";
const FOREIGN_CHAT_ID = "55555555-5555-4555-8555-555555555556";
const MISSING_ID = "99999999-9999-4999-8999-999999999999";
const DISABLED_WORLD_ID = "12121212-1212-4121-8121-121212121212";
const DISABLED_QUEST_ID = "23232323-2323-4232-8232-232323232323";
const ACCEPT_WORLD_ID = "34343434-3434-4343-8343-343434343434";
const ACCEPT_QUEST_ID = "45454545-4545-4545-8545-454545454545";

interface QuestRow {
  id: string;
  name: string;
  status: string;
  description?: string | null;
  priority?: number;
  deadline?: string | null;
  rewards?: string;
}

interface QuestList {
  data: QuestRow[];
  pagination: { total: number };
}

/**
 * @param db
 * @param userId
 * @param userRole
 */
function makeApp(db: Kysely<DB>, userId?: string, userRole?: string,) {
  const app = new Elysia({ name: "test-quests", },);
  if (userId) {
    app.derive(() => ({ userId, userRole, }));
  }

  return app.use(questsRoutes({ database: db, },),);
}

/**
 * @param url
 * @param body
 */
function postJson(url: string, body: unknown,): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", },
    body: JSON.stringify(body,),
  },);
}

/**
 * @param url
 * @param body
 */
function putJson(url: string, body: unknown,): Request {
  return new Request(url, {
    method: "PUT",
    headers: { "content-type": "application/json", },
    body: JSON.stringify(body,),
  },);
}

describe("quest routes", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: "owner" as never, },);
    await insertUsers(db, "stranger", "Stranger", { id: "stranger" as never, },);
    await insertActors(db, "Owner", { id: "owner" as never, actor_type: "user" as never, },);
// hint: Logic changed on both sides. Requires understanding intent of each change.
// hint: Logic changed on both sides. Requires understanding intent of each change.
    await insertWorlds(db, "owner", "Quest World", {
      id: WORLD_ID as never,
      rpg_enabled: 1,
      rpg_quests: 1,
    },);

    await insertWorlds(db, "owner", "Disabled Quest World", { id: DISABLED_WORLD_ID as never, },);
    await insertQuests(db, DISABLED_WORLD_ID, "owner", "Locked quest", "collection", 5, {
      id: DISABLED_QUEST_ID as never,
      status: "offered" as never,
    },);

    await insertChats(db, "Quest Chat", "owner", { id: CHAT_ID as never, world_id: WORLD_ID, },);
    await insertChats(db, "Foreign Private Chat", "stranger", { id: FOREIGN_CHAT_ID as never, },);
    await insertQuests(db, WORLD_ID, "owner", "Find sword", "collection", 10, {
      id: QUEST_ID as never,
    },);

    await insertQuests(db, WORLD_ID, "owner", "Doomed quest", "collection", 5, {
      id: DOOMED_ID as never,
    },);

    await insertQuestProgress(db, QUEST_ID, CHAT_ID, { progress: 4, },);
  },);

  afterAll(() => sqlite.close());

  test("GET world quests lists active quests with a total", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/quests`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as QuestList;
    expect(body.pagination.total,).toBe(2,);
    expect(body.data.map((quest,) => quest.name).sort(),).toEqual(
      ["Doomed quest", "Find sword",],
    );
  });

  test("GET world quests returns 404 for unknown, foreign, and anon callers", async () => {
    const missing = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/worlds/${MISSING_ID}/quests`,),
    );

    expect(missing.status,).toBe(404,);
    const foreign = await makeApp(db, "stranger", "user",).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/quests`,),
    );

    expect(foreign.status,).toBe(404,);
    const anon = await makeApp(db,).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/quests`,),
    );

    expect(anon.status,).toBe(404,);
  });

  test("POST world quests creates a quest listed afterwards", async () => {
    const authed = makeApp(db, "owner", "user",);
    const created = await authed.handle(
      postJson(`http://localhost/api/worlds/${WORLD_ID}/quests`, {
        name: "Rescue the bard",
        type: "rescue",
        category: "side",
      },),
    );

    expect(created.status,).toBe(201,);
    const createdBody = await created.json() as { id: string };
    expect(typeof createdBody.id,).toBe("string",);

    const listed = await authed.handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/quests`,),
    );

    const listedBody = await listed.json() as QuestList;
    expect(listedBody.pagination.total,).toBe(3,);
    expect(listedBody.data.some((quest,) => quest.id === createdBody.id),).toBe(true,);
  });

  test("POST world quests rejects a missing name (422) and unknown worlds (404)", async () => {
    const bad = await makeApp(db, "owner", "user",).handle(
      postJson(`http://localhost/api/worlds/${WORLD_ID}/quests`, {},),
    );

    expect(bad.status,).toBe(422,);
    const missing = await makeApp(db, "owner", "user",).handle(
      postJson(`http://localhost/api/worlds/${MISSING_ID}/quests`, { name: "Ghost", },),
    );

    expect(missing.status,).toBe(404,);
  });

  test("POST world quests persists UI fields and accept transitions offered quest", async () => {
    const fullWorldId = "56565656-5656-4565-8565-565656565656";
    await insertWorlds(db, "owner", "Full Quest World", {
      id: fullWorldId as never,
      rpg_enabled: 1,
      rpg_quests: 1,
    },);

    const authed = makeApp(db, "owner", "user",);
    const created = await authed.handle(
      postJson(`http://localhost/api/worlds/${fullWorldId}/quests`, {
        name: "Offered rescue",
        type: "rescue",
        category: "side",
        description: "Save the scout",
        priority: 8,
        target: 3,
        deadline: "2027-02-01",
        rewards: { xp: 40, items: [{ itemId: "gem", quantity: 1, },], },
        narrativeHooks: [{ progress: 1, narrative: "Find the trail", },],
        giverActorId: "owner",
      },),
    );

    expect(created.status,).toBe(201,);
    const createdBody = await created.json() as { id: string };
    const quest = await authed.handle(new Request(`http://localhost/api/quests/${createdBody.id}`,),);
    const questBody = await quest.json() as QuestRow & {
      giver_actor_id: string | null;
      narrative_hooks: string;
      target: number;
    };

    expect(questBody.status,).toBe("offered",);
    expect(questBody.priority,).toBe(8,);
    expect(questBody.target,).toBe(3,);
    expect(questBody.deadline,).toBe("2027-02-01",);
    expect(questBody.giver_actor_id,).toBe("owner",);
    expect(JSON.parse(questBody.rewards ?? "{}",),).toEqual({
      xp: 40,
      items: [{ itemId: "gem", quantity: 1, },],
    },);

    expect(JSON.parse(questBody.narrative_hooks,),).toEqual([{ progress: 1, narrative: "Find the trail", },],);

    const accepted = await authed.handle(
      postJson(`http://localhost/api/quests/${createdBody.id}/accept`, { assigneeActorId: "owner", },),
    );

    expect(accepted.status,).toBe(200,);
    const acceptedBody = await accepted.json() as {
      quest: QuestRow & { assignee_actor_id: string | null };
      accepted: boolean;
    };

    expect(acceptedBody.accepted,).toBe(true,);
    expect(acceptedBody.quest.status,).toBe("active",);
    expect(acceptedBody.quest.assignee_actor_id,).toBe("owner",);
  });

  test("GET quest returns the seeded quest", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/quests/${QUEST_ID}`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as QuestRow;
    expect(body.id,).toBe(QUEST_ID,);
    expect(body.name,).toBe("Find sword",);
    expect(body.status,).toBe("active",);
  });

  test("GET quest returns 404 for unknown, foreign, and anon callers", async () => {
    const missing = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/quests/${MISSING_ID}`,),
    );

    expect(missing.status,).toBe(404,);
    const foreign = await makeApp(db, "stranger", "user",).handle(
      new Request(`http://localhost/api/quests/${QUEST_ID}`,),
    );

    expect(foreign.status,).toBe(404,);
    const anon = await makeApp(db,).handle(
      new Request(`http://localhost/api/quests/${QUEST_ID}`,),
    );

    expect(anon.status,).toBe(401,);
  });

  test("PUT quest renames the quest persistently", async () => {
    const authed = makeApp(db, "owner", "user",);
    const updated = await authed.handle(
      putJson(`http://localhost/api/quests/${QUEST_ID}`, { name: "Find the axe", },),
    );

    expect(updated.status,).toBe(200,);
    const updatedBody = await updated.json() as QuestRow;
    expect(updatedBody.name,).toBe("Find the axe",);

    const refetched = await authed.handle(
      new Request(`http://localhost/api/quests/${QUEST_ID}`,),
    );

    const refetchedBody = await refetched.json() as QuestRow;
    expect(refetchedBody.name,).toBe("Find the axe",);
  });

  test("PUT quest persists priority, deadline, rewards, and nullable description", async () => {
    const authed = makeApp(db, "owner", "user",);
    const deadline = "2027-02-01T00:00:00.000Z";
    const rewards = { xp: 100, items: [{ itemId: "gem", quantity: 2, },], };
    const updated = await authed.handle(
      putJson(`http://localhost/api/quests/${QUEST_ID}`, {
        priority: 9,
        deadline,
        rewards,
        description: null,
      },),
    );

    expect(updated.status,).toBe(200,);
    const updatedBody = await updated.json() as QuestRow;
    expect(updatedBody.priority,).toBe(9,);
    expect(updatedBody.deadline,).toBe(deadline,);
    expect(JSON.parse(updatedBody.rewards ?? "null",),).toEqual(rewards,);
    expect(updatedBody.description,).toBeNull();

    const refetched = await authed.handle(
      new Request(`http://localhost/api/quests/${QUEST_ID}`,),
    );

    const refetchedBody = await refetched.json() as QuestRow;
    expect(refetchedBody.priority,).toBe(9,);
    expect(refetchedBody.deadline,).toBe(deadline,);
    expect(JSON.parse(refetchedBody.rewards ?? "null",),).toEqual(rewards,);
    expect(refetchedBody.description,).toBeNull();
  });

  test("PUT quest rejects malformed priority, deadline, rewards, and description (422)", async () => {
    const authed = makeApp(db, "owner", "user",);
    for (
      const payload of [
        { priority: "high", },
        { priority: 1.5, },
        { deadline: 123, },
        { rewards: { xp: "bad", }, },
        { rewards: { items: [{ itemId: "gem", quantity: "two", },], }, },
        { description: 42, },
      ]
    ) {
      const res = await authed.handle(
        putJson(`http://localhost/api/quests/${QUEST_ID}`, payload,),
      );

      expect(res.status, JSON.stringify(payload,),).toBe(422,);
    }
  });

  test("PUT quest returns 404 for unknown quests", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      putJson(`http://localhost/api/quests/${MISSING_ID}`, { name: "Ghost", },),
    );

    expect(res.status,).toBe(404,);
  });

  test("GET quest progress returns the seeded entry", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/quests/${QUEST_ID}/progress/${CHAT_ID}`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { quest_id: string; chat_id: string; progress: number };
    expect(body.quest_id,).toBe(QUEST_ID,);
    expect(body.chat_id,).toBe(CHAT_ID,);
    expect(body.progress,).toBe(4,);
  });

  test("GET quest progress defaults to zero without a row", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(
        `http://localhost/api/quests/${DOOMED_ID}/progress/${CHAT_ID}`,
      ),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { questId: string; chatId: string; progress: number };
    expect(body.questId,).toBe(DOOMED_ID,);
    expect(body.chatId,).toBe(CHAT_ID,);
    expect(body.progress,).toBe(0,);
  });

  test("POST quest progress rejects a non-positive delta (422)", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      postJson(`http://localhost/api/quests/${QUEST_ID}/progress`, { delta: 0, },),
    );

    expect(res.status,).toBe(422,);
  });

  test("POST quest progress defaults delta to 1 on an empty body", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      postJson(`http://localhost/api/quests/${QUEST_ID}/progress`, {},),
    );

    expect(res.status,).toBe(200,);
  });

  test("GET quest progress returns 404 for unknown quests", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/quests/${MISSING_ID}/progress/${CHAT_ID}`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("DELETE quest abandons it and drops it from the active list", async () => {
    const authed = makeApp(db, "owner", "user",);
    const deleted = await authed.handle(
      new Request(`http://localhost/api/quests/${DOOMED_ID}`, { method: "DELETE", },),
    );

    expect(deleted.status,).toBe(204,);
    expect(await deleted.text(),).toBe("",);
    const refetched = await authed.handle(
      new Request(`http://localhost/api/quests/${DOOMED_ID}`,),
    );

    expect(refetched.status,).toBe(200,);
    const refetchedBody = await refetched.json() as QuestRow;
    expect(refetchedBody.status,).toBe("abandoned",);
    const listed = await authed.handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/quests`,),
    );

    const listedBody = await listed.json() as QuestList;
    expect(listedBody.pagination.total,).toBe(2,);
    expect(listedBody.data.some((quest,) => quest.id === DOOMED_ID),).toBe(false,);
  });

  test("DELETE quest returns 404 for unknown quests", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/quests/${MISSING_ID}`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(404,);
  });

  test("DELETE quest returns 401 without auth", async () => {
    const res = await makeApp(db,).handle(
      new Request(`http://localhost/api/quests/${DOOMED_ID}`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(401,);
  });

  test("GET world quests exposes completed/failed history and filters by ?status=", async () => {
    const authed = makeApp(db, "owner", "user",);
    await insertQuests(db, WORLD_ID, "owner", "Finished quest", "collection", 5, {
      id: "77777777-7777-4777-8777-777777777777" as never,
      status: "completed" as never,
    },);

    await insertQuests(db, WORLD_ID, "owner", "Lost quest", "collection", 5, {
      id: "88888888-8888-4888-8888-888888888888" as never,
      status: "failed" as never,
    },);

    const all = await authed.handle(new Request(`http://localhost/api/worlds/${WORLD_ID}/quests`,),);
    const allBody = await all.json() as QuestList;
    expect(allBody.data.some((quest,) => quest.status === "completed"),).toBe(true,);
    expect(allBody.data.some((quest,) => quest.status === "failed"),).toBe(true,);

    const failed = await authed.handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/quests?status=failed`,),
    );

    const failedBody = await failed.json() as QuestList;
    expect(failedBody.pagination.total,).toBe(1,);
    expect(failedBody.data.map((quest,) => quest.status),).toEqual(["failed",],);

    const bogus = await authed.handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/quests?status=bogus`,),
    );

    expect(bogus.status,).toBe(400,);
  });

  test("POST quest progress denies a foreign chat and writes no row", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      postJson(`http://localhost/api/quests/${QUEST_ID}/progress`, { chatId: FOREIGN_CHAT_ID, delta: 1, },),
    );

    expect([403, 404,],).toContain(res.status,);
    const rows = await db
      .selectFrom("quest_progress",)
      .select("id",)
      .where("chat_id", "=", FOREIGN_CHAT_ID,)
      .execute();

    expect(rows,).toHaveLength(0,);
  });

  test("GET quest progress for a foreign chat returns 404", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/quests/${QUEST_ID}/progress/${FOREIGN_CHAT_ID}`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("POST quest accept accepts an offered quest in an enabled world", async () => {
    await insertWorlds(db, "owner", "Accept World", {
      id: ACCEPT_WORLD_ID as never,
      rpg_enabled: 1,
      rpg_quests: 1,
    },);

    await insertQuests(db, ACCEPT_WORLD_ID, "owner", "Offered quest", "collection", 5, {
      id: ACCEPT_QUEST_ID as never,
      status: "offered" as never,
    },);

    const res = await makeApp(db, "owner", "user",).handle(
      postJson(`http://localhost/api/quests/${ACCEPT_QUEST_ID}/accept`, {},),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { quest: QuestRow; accepted: boolean };
    expect(body.accepted,).toBe(true,);
    expect(body.quest.status,).toBe("active",);
  });

  test("rpg_quests disabled blocks every quest endpoint with 403 and writes nothing", async () => {
    const authed = makeApp(db, "owner", "user",);
    const requests = [
      new Request(`http://localhost/api/worlds/${DISABLED_WORLD_ID}/quests`,),
      postJson(`http://localhost/api/worlds/${DISABLED_WORLD_ID}/quests`, { name: "Blocked", },),
      new Request(`http://localhost/api/quests/${DISABLED_QUEST_ID}`,),
      putJson(`http://localhost/api/quests/${DISABLED_QUEST_ID}`, { priority: 3, },),
      new Request(`http://localhost/api/quests/${DISABLED_QUEST_ID}`, { method: "DELETE", },),
      postJson(`http://localhost/api/quests/${DISABLED_QUEST_ID}/accept`, {},),
      postJson(`http://localhost/api/quests/${DISABLED_QUEST_ID}/progress`, { delta: 1, },),
      new Request(`http://localhost/api/quests/${DISABLED_QUEST_ID}/progress/${CHAT_ID}`,),
    ];

    for (const req of requests) {
      const res = await authed.handle(req,);
      expect(res.status,).toBe(403,);
      const body = await res.json() as { code: string; error: string };
      expect(body.code,).toBe("FORBIDDEN",);
      expect(body.error,).toContain("quests",);
    }

    const row = await db
      .selectFrom("quests",)
      .select(["name", "status",],)
      .where("id", "=", DISABLED_QUEST_ID,)
      .executeTakeFirstOrThrow();

    expect(row.name,).toBe("Locked quest",);
    expect(row.status,).toBe("offered",);
  });
});
