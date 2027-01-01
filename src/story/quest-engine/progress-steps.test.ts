// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { QuestStatus, QuestType, WorldEventType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertQuests,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import type { CollectionQuestConfig, WorldEvent, } from "../types";
import { QuestEngine, } from "./index";
import { applyProgress, calculateProgress, } from "./progress-steps";
import type { ProgressQuestRow, } from "./types";

let db: Kysely<DB>;
let engine: QuestEngine;
let worldId: string;
let userId: string;
let creatorId: string;
let chatId: string;

const COLLECTION: CollectionQuestConfig = {
  type: "collection",
  sources: ["test",],
  items: [{ itemId: "iron sword", quantity: 2, },],
};

beforeAll(() => {
  createLogger({ level: "error", },);
},);

beforeEach(async () => {
  ({ db, } = await createTestDb());
  engine = new QuestEngine(db,);
  userId = uid();
  await insertUsers(db, `user-${userId}`, "Owner", { id: userId, } as never,);
  creatorId = uid();
  await insertActors(db, "Quest Giver", { id: creatorId, owner_id: userId, } as never,);
  worldId = uid();
  await insertWorlds(db, userId, "Quest World", { id: worldId, } as never,);
  chatId = uid();
  await insertChats(db, "Quest Chat", userId, { id: chatId, } as never,);
},);

afterEach(async () => {
  await db.destroy();
},);

function transferEvent(itemName: string,): WorldEvent {
  return {
    type: WorldEventType.ItemTransfer,
    timestamp: new Date().toISOString(),
    data: { itemName, },
    description: "picked up loot",
  };
}

async function createQuest(target = 100,): Promise<string> {
  return engine.createQuest({
    worldId,
    creatorId,
    name: "Arm the guard",
    description: null,
    type: QuestType.Collection,
    config: COLLECTION,
    target,
  },);
}

async function loadQuestRow(id: string,): Promise<ProgressQuestRow> {
  return db.selectFrom("quests",).selectAll().where("id", "=", id,).executeTakeFirstOrThrow() as Promise<
    ProgressQuestRow
  >;
}

describe("calculateProgress", () => {
  test("collection quest advances only on matching item transfers", async () => {
    const quest = await loadQuestRow(await createQuest(),);
    expect(calculateProgress(quest, transferEvent("Iron Sword",),),).toBe(50,);
    expect(calculateProgress(quest, transferEvent("Wooden Shield",),),).toBe(0,);
  });

  test("malformed or typeless configs yield zero", async () => {
    const brokenId = await insertQuests(db, worldId, creatorId, "Broken", QuestType.Collection, 100, {
      config: "not json",
    } as never,);

    expect(calculateProgress(await loadQuestRow(brokenId,), transferEvent("Iron Sword",),),).toBe(0,);

    const typelessId = await insertQuests(db, worldId, creatorId, "Typeless", QuestType.Collection, 100, {
      config: JSON.stringify({ sources: [], },),
    } as never,);

    expect(calculateProgress(await loadQuestRow(typelessId,), transferEvent("Iron Sword",),),).toBe(0,);
  });
});

describe("applyProgress", () => {
  test("persists a partial advance and returns the entry", async () => {
    const quest = await loadQuestRow(await createQuest(100,),);
    const entry = await applyProgress({ db, }, quest, chatId, 30,);

    expect(entry,).toMatchObject({
      questId: quest.id,
      previousProgress: 0,
      newProgress: 30,
      target: 100,
      delta: 30,
      completed: false,
      milestoneHit: null,
    },);

    expect(quest.progress,).toBe(30,);

    const stored = await db.selectFrom("quests",).select(["progress", "status",],).where("id", "=", quest.id,)
      .executeTakeFirstOrThrow();

    expect(stored.progress,).toBe(30,);
    expect(stored.status,).toBe(QuestStatus.Active,);
  });

  test("reaching the target completes the quest in the transaction", async () => {
    const quest = await loadQuestRow(await createQuest(50,),);
    const entry = await applyProgress({ db, }, quest, chatId, 999, "msg-1",);

    expect(entry.newProgress,).toBe(50,);
    expect(entry.completed,).toBe(true,);

    const stored = await db.selectFrom("quests",).select(["progress", "status", "completed_at",],).where(
      "id",
      "=",
      quest.id,
    ).executeTakeFirstOrThrow();

    expect(stored.progress,).toBe(50,);
    expect(stored.status,).toBe(QuestStatus.Completed,);
    expect(stored.completed_at,).not.toBeNull();
  });
});
