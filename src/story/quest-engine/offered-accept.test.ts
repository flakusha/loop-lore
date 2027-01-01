// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Offered/accept lifecycle (FIX4): create-as-offered when a giver offers to
 * another actor, accept transition + idempotency, applyEvents production
 * wiring of processEvent, and item rewards granting world_items instances.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { QuestProgressStatus, QuestType, WorldEventType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { applyEvents, } from "../events";
import { ItemsService, } from "../items";
import type { CollectionQuestConfig, WorldEvent, } from "../types";
import { QuestEngine, } from "./index";
import { QuestPrerequisitesError, QuestStateError, } from "./lifecycle";

let db: Kysely<DB>;
let sqlite: import("bun:sqlite").Database;
let engine: QuestEngine;
let items: ItemsService;
let worldId: string;
let userId: string;
let giverId: string;
let assigneeId: string;
let chatId: string;

const COLLECTION: CollectionQuestConfig = {
  type: "collection",
  sources: ["test",],
  items: [{ itemId: "iron sword", quantity: 2, },],
};

function transferEvent(itemName: string,): WorldEvent {
  return {
    type: WorldEventType.ItemTransfer,
    timestamp: new Date().toISOString(),
    data: { itemName, },
    description: "picked up loot",
  };
}

async function statusOf(id: string,): Promise<string> {
  const row = await db.selectFrom("quests",).select(["status", "progress", "assignee_actor_id",],).where("id", "=", id,)
    .executeTakeFirstOrThrow();

  return row.status;
}

async function insertProgressRow(questId: string, status: QuestProgressStatus,): Promise<void> {
  await db.insertInto("quest_progress",).values({
    id: uid(),
    quest_id: questId,
    chat_id: chatId,
    status,
    contributed_events: "[]",
  },).execute();
}

async function snapshotQuest(questId: string,): Promise<string> {
  const quest = await db.selectFrom("quests",).selectAll().where("id", "=", questId,).executeTakeFirstOrThrow();
  const progress = await db.selectFrom("quest_progress",).selectAll().where("quest_id", "=", questId,).orderBy("id",)
    .execute();

  return JSON.stringify({ quest, progress, },);
}

async function createQuest(
  extra: {
    giverActorId?: string;
    assigneeActorId?: string;
    rewards?: { items: { itemId: string; quantity: number }[] };
  },
): Promise<string> {
  return engine.createQuest({
    worldId,
    creatorId: giverId,
    name: "Arm the guard",
    description: null,
    type: QuestType.Collection,
    config: COLLECTION,
    target: 100,
    ...extra,
  },);
}

beforeAll(() => {
  createLogger({ level: "error", },);
},);

beforeEach(async () => {
  ({ db, sqlite, } = await createTestDb());
  engine = new QuestEngine(db, undefined, new ItemsService(db,),);
  items = new ItemsService(db,);
  userId = uid();
  await insertUsers(db, `user-${userId}`, "Owner", { id: userId, } as never,);
  giverId = uid();
  await insertActors(db, "Quest Giver", { id: giverId, owner_id: userId, } as never,);
  assigneeId = uid();
  await insertActors(db, "Hero", { id: assigneeId, owner_id: userId, } as never,);
  worldId = uid();
  await insertWorlds(db, userId, "Quest World", {
    id: worldId,
    rpg_enabled: 1,
    rpg_quests: 1,
  } as never,);

  chatId = uid();
  await insertChats(db, "Quest Chat", userId, { id: chatId, } as never,);
},);

afterEach(async () => {
  await db.destroy();
},);

describe("offered/accept lifecycle", () => {
  test("giver offering to another actor creates offered; events do not advance it until accepted", async () => {
    const id = await createQuest({ giverActorId: giverId, assigneeActorId: assigneeId, },);
    expect(await statusOf(id,),).toBe("offered",);
    await engine.processEvent(worldId, chatId, [transferEvent("iron sword",),],);
    const row = await db.selectFrom("quests",).select("progress",).where("id", "=", id,).executeTakeFirstOrThrow();
    expect(row.progress,).toBe(0,);
  });

  test("accept transitions offered -> active, binds assignee, and is idempotent", async () => {
    const id = await createQuest({ giverActorId: giverId, },);
    await insertProgressRow(id, QuestProgressStatus.Ignored,);
    expect(await statusOf(id,),).toBe("offered",);
    expect(await engine.acceptQuest(id, assigneeId,),).toBe(true,);
    expect(await statusOf(id,),).toBe("active",);
    const row = await db.selectFrom("quests",).select("assignee_actor_id",).where("id", "=", id,)
      .executeTakeFirstOrThrow();

    expect(row.assignee_actor_id,).toBe(assigneeId,);
    const progress = await db.selectFrom("quest_progress",).select("status",).where("quest_id", "=", id,)
      .executeTakeFirstOrThrow();

    expect(progress.status,).toBe(QuestProgressStatus.Active,);
    expect(await engine.acceptQuest(id, assigneeId,),).toBe(false,);
    expect(await statusOf(id,),).toBe("active",);
  });

  test("self-assigned quest (giver === assignee) starts active", async () => {
    const id = await createQuest({ giverActorId: assigneeId, assigneeActorId: assigneeId, },);
    expect(await statusOf(id,),).toBe("active",);
  });

  test("no giver keeps back-compat active creation", async () => {
    const id = await createQuest({},);
    expect(await statusOf(id,),).toBe("active",);
  });

  test("accepting a completed quest throws", async () => {
    const id = await createQuest({ giverActorId: giverId, assigneeActorId: assigneeId, },);
    await engine.acceptQuest(id,);
    await engine.advanceProgress(id, chatId, 100,);
    expect(await statusOf(id,),).toBe("completed",);
    expect(engine.acceptQuest(id,),).rejects.toThrow();
  });

  test("accept rolls back both writes when the progress update fails", async () => {
    const id = await createQuest({ giverActorId: giverId, },);
    await insertProgressRow(id, QuestProgressStatus.Ignored,);
    const before = await snapshotQuest(id,);
    sqlite.exec(
      `CREATE TRIGGER fail_accept_progress_update BEFORE UPDATE ON quest_progress
       BEGIN SELECT RAISE(ABORT, 'simulated progress update failure'); END;`,
    );

    try {
      await expect(engine.acceptQuest(id, assigneeId,),).rejects.toThrow();
      expect(await snapshotQuest(id,),).toBe(before,);
    } finally {
      sqlite.exec("DROP TRIGGER fail_accept_progress_update;",);
    }
  });

  test("accept reuses a caller-supplied transaction without nesting", async () => {
    const id = await createQuest({ giverActorId: giverId, },);
    await db.transaction().execute(async (trx,) => {
      const trxEngine = new QuestEngine(trx,);
      expect(await trxEngine.acceptQuest(id, assigneeId,),).toBe(true,);
    },);

    expect(await statusOf(id,),).toBe("active",);
  });

  test("accept enforces completed prerequisites in the same world", async () => {
    const prereqId = await engine.createQuest({
      worldId,
      creatorId: giverId,
      name: "First chapter",
      description: null,
      type: QuestType.Collection,
      config: COLLECTION,
      target: 10,
    },);

    const chainedId = await engine.createQuest({
      worldId,
      creatorId: giverId,
      name: "Final chapter",
      description: null,
      type: QuestType.Collection,
      config: { ...COLLECTION, prerequisites: [prereqId, prereqId,], storyEnd: true, },
      target: 10,
      giverActorId: giverId,
    },);

    expect(await statusOf(chainedId,),).toBe("offered",);
    await expect(engine.acceptQuest(chainedId,),).rejects.toThrow(QuestPrerequisitesError,);
    expect(await statusOf(chainedId,),).toBe("offered",);

    await engine.advanceProgress(prereqId, chatId, 10,);
    expect(await statusOf(prereqId,),).toBe("completed",);
    expect(await engine.acceptQuest(chainedId,),).toBe(true,);
    expect(await statusOf(chainedId,),).toBe("active",);
  });

  test("accept rejects a prerequisite completed only in another world", async () => {
    const otherWorldId = uid();
    await insertWorlds(db, userId, "Other Quest World", { id: otherWorldId, } as never,);
    const foreignPrereq = await engine.createQuest({
      worldId: otherWorldId,
      creatorId: giverId,
      name: "Foreign chapter",
      description: null,
      type: QuestType.Collection,
      config: COLLECTION,
      target: 10,
    },);

    await engine.advanceProgress(foreignPrereq, chatId, 10,);
    expect(await statusOf(foreignPrereq,),).toBe("completed",);

    const chainedId = await engine.createQuest({
      worldId,
      creatorId: giverId,
      name: "Local chapter",
      description: null,
      type: QuestType.Collection,
      config: { ...COLLECTION, prerequisites: [foreignPrereq,], },
      target: 10,
      giverActorId: giverId,
    },);

    await expect(engine.acceptQuest(chainedId,),).rejects.toThrow(QuestPrerequisitesError,);
    expect(await statusOf(chainedId,),).toBe("offered",);
  });

  test("QuestStateError constructor sets name, message, and code", () => {
    const err = new QuestStateError("Quest x is not acceptable", "invalid_state",);
    expect(err,).toBeInstanceOf(Error,);
    expect(err,).toBeInstanceOf(QuestStateError,);
    expect(err.name,).toBe("QuestStateError",);
    expect(err.code,).toBe("invalid_state",);
    expect(err.message,).toBe("Quest x is not acceptable",);
  });

  test("accepting a missing quest throws QuestStateError not_found", async () => {
    let caught: unknown;
    try {
      await engine.acceptQuest("missing-quest-id",);
    } catch (error) {
      caught = error;
    }

    expect(caught,).toBeInstanceOf(QuestStateError,);
    const err = caught as QuestStateError;
    expect(err.name,).toBe("QuestStateError",);
    expect(err.code,).toBe("not_found",);
    expect(err.message,).toBe("Quest missing-quest-id not found",);
  });

  test("accepting a completed quest throws QuestStateError invalid_state", async () => {
    const id = await createQuest({ giverActorId: giverId, assigneeActorId: assigneeId, },);
    await engine.acceptQuest(id,);
    await engine.advanceProgress(id, chatId, 100,);
    expect(await statusOf(id,),).toBe("completed",);

    let caught: unknown;
    try {
      await engine.acceptQuest(id,);
    } catch (error) {
      caught = error;
    }

    expect(caught,).toBeInstanceOf(QuestStateError,);
    const err = caught as QuestStateError;
    expect(err.name,).toBe("QuestStateError",);
    expect(err.code,).toBe("invalid_state",);
    expect(err.message,).toBe(`Quest ${id} is completed, cannot accept`,);
  });
});

describe("applyEvents production wiring", () => {
  test("applied play events advance quests only when chatId is supplied", async () => {
    const id = await createQuest({},);
    const event = transferEvent("iron sword",);
    await applyEvents({ db, worldId, events: [event,], },);
    let row = await db.selectFrom("quests",).select("progress",).where("id", "=", id,).executeTakeFirstOrThrow();
    expect(row.progress,).toBe(0,);
    await applyEvents({ db, worldId, events: [event,], chatId, },);
    row = await db.selectFrom("quests",).select("progress",).where("id", "=", id,).executeTakeFirstOrThrow();
    expect(row.progress,).toBeGreaterThan(0,);
  });

  test("disabled rpg_quests skips quest progress but still records the timeline event", async () => {
    const id = await createQuest({},);
    await db.updateTable("worlds",).set({ rpg_quests: 0, },).where("id", "=", worldId,).execute();
    const event = transferEvent("iron sword",);
    const results = await applyEvents({ db, worldId, events: [event,], chatId, },);
    expect(results[0]?.applied,).toBe(true,);
    const row = await db.selectFrom("quests",).select("progress",).where("id", "=", id,).executeTakeFirstOrThrow();
    expect(row.progress,).toBe(0,);
    const timeline = await db.selectFrom("world_timeline_events",).select(["description",],).where(
      "world_id",
      "=",
      worldId,
    )
      .execute();

    expect(timeline,).toHaveLength(1,);
    expect(timeline[0]?.description,).toBe("picked up loot",);
  });
});

describe("item reward instances (Q3)", () => {
  test("reward naming an existing definition grants a world_items instance to the assignee", async () => {
    const defId = await items.createDefinition({
      worldId,
      name: "Reward Blade",
      description: "pre-existing",
      category: "quest_item",
      rarity: "uncommon",
      stackable: true,
      maxStack: 5,
      properties: {},
      value: 0,
      weight: 0.1,
    },);

    const id = await createQuest({
      giverActorId: giverId,
      assigneeActorId: assigneeId,
      rewards: { items: [{ itemId: defId, quantity: 2, },], },
    },);

    await engine.acceptQuest(id,);
    await engine.advanceProgress(id, chatId, 100,);
    const instances = await db.selectFrom("world_items",).selectAll().where("world_id", "=", worldId,).where(
      "item_id",
      "=",
      defId,
    ).execute();

    expect(instances,).toHaveLength(1,);
    expect(instances[0]?.owner_actor_id,).toBe(assigneeId,);
    expect(instances[0]?.quantity,).toBe(2,);
    const defs = await items.listDefinitions(worldId,);
    expect(defs.filter((d,) => d.name === defId),).toHaveLength(0,);
  });

  test("reward naming no definition mints one and still grants the instance", async () => {
    const id = await createQuest({
      giverActorId: giverId,
      assigneeActorId: assigneeId,
      rewards: { items: [{ itemId: "Shiny Gem", quantity: 1, },], },
    },);

    await engine.acceptQuest(id,);
    await engine.advanceProgress(id, chatId, 100,);
    const defs = await items.listDefinitions(worldId,);
    const gem = defs.find((d,) => d.name === "Shiny Gem");
    expect(gem,).toBeDefined();
    const instances = await db.selectFrom("world_items",).selectAll().where("world_id", "=", worldId,).where(
      "item_id",
      "=",
      gem!.id,
    ).execute();

    expect(instances,).toHaveLength(1,);
    expect(instances[0]?.owner_actor_id,).toBe(assigneeId,);
  });
});
