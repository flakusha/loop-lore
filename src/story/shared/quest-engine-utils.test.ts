// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * transitionQuestStatus transaction atomicity: quest status + quest progress
 * writes commit or roll back together, and caller transactions are reused.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { QuestProgressStatus, QuestStatus, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { transitionQuestStatus, } from "./quest-engine-utils";

let db: Kysely<DB>;
let sqlite: import("bun:sqlite").Database;
let worldId: string;
let actorId: string;
let chatId: string;

async function insertQuest(initialStatus: QuestStatus = QuestStatus.Active,): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .insertInto("quests",)
    .values({
      id,
      world_id: worldId,
      creator_id: actorId,
      name: `test-quest-${id}`,
      description: null,
      type: "collection",
      status: initialStatus,
      target: 5,
      rewards: "{}",
      narrative_hooks: "[]",
    },)
    .execute();

  return id;
}

async function insertProgressRow(questId: string, status: QuestProgressStatus,): Promise<void> {
  await db
    .insertInto("quest_progress",)
    .values({
      id: crypto.randomUUID(),
      quest_id: questId,
      chat_id: chatId,
      status,
      contributed_events: "[]",
    },)
    .execute();
}

async function statuses(questId: string,): Promise<{ quest: string; progress: string | undefined }> {
  const quest = await db.selectFrom("quests",).select("status",).where("id", "=", questId,).executeTakeFirstOrThrow();
  const progress = await db.selectFrom("quest_progress",).select("status",).where("quest_id", "=", questId,)
    .executeTakeFirst();

  return { quest: quest.status, progress: progress?.status, };
}

async function snapshotQuest(questId: string,): Promise<string> {
  const quest = await db.selectFrom("quests",).selectAll().where("id", "=", questId,).executeTakeFirstOrThrow();
  const progress = await db.selectFrom("quest_progress",).selectAll().where("quest_id", "=", questId,).orderBy("id",)
    .execute();

  return JSON.stringify({ quest, progress, },);
}

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, sqlite, } = await createTestDb());
  const userId = uid();
  await insertUsers(db, `user-${userId}`, "Owner", { id: userId, } as never,);
  actorId = uid();
  await insertActors(db, "Quest Utils Creator", { id: actorId, owner_id: userId, } as never,);
  worldId = uid();
  await insertWorlds(db, userId, "Quest Utils World", { id: worldId, } as never,);
  chatId = uid();
  await insertChats(db, "Quest Utils Chat", userId, { id: chatId, } as never,);
},);

afterAll(async () => {
  await db.destroy();
},);

describe("transitionQuestStatus atomicity", () => {
  test("updates the quest and its progress rows together on success", async () => {
    const questId = await insertQuest();
    await insertProgressRow(questId, QuestProgressStatus.Active,);
    await transitionQuestStatus(db, questId, QuestStatus.Failed, QuestProgressStatus.Failed,);
    expect(await statuses(questId,),).toEqual({
      quest: QuestStatus.Failed,
      progress: QuestProgressStatus.Failed,
    },);
  });

  test("rolls back the quest status when updating progress rows fails", async () => {
    const questId = await insertQuest();
    await insertProgressRow(questId, QuestProgressStatus.Active,);
    const before = await snapshotQuest(questId,);
    sqlite.exec(
      `CREATE TRIGGER fail_transition_progress_update BEFORE UPDATE ON quest_progress
       BEGIN SELECT RAISE(ABORT, 'simulated progress update failure'); END;`,
    );

    try {
      await expect(
        transitionQuestStatus(db, questId, QuestStatus.Failed, QuestProgressStatus.Failed,),
      ).rejects.toThrow();

      expect(await snapshotQuest(questId,),).toBe(before,);
    } finally {
      sqlite.exec("DROP TRIGGER fail_transition_progress_update;",);
    }
  });

  test("reuses an ambient caller transaction without nesting", async () => {
    const questId = await insertQuest();
    await insertProgressRow(questId, QuestProgressStatus.Active,);
    await db.transaction().execute(async (trx,) => {
      await transitionQuestStatus(trx, questId, QuestStatus.Failed, QuestProgressStatus.Failed,);
    },);

    expect(await statuses(questId,),).toEqual({
      quest: QuestStatus.Failed,
      progress: QuestProgressStatus.Failed,
    },);
  });
});
