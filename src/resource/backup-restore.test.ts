// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Owner-scoped restore at the service boundary: the confirm gate, and the
// producer→consumer contract for world backups — the scheduler names the chat,
// the restore appends the backed-up snapshot as the newest game state.
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { sql, } from "kysely";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { insertUsers, } from "../test-utils/insert-helpers";
import { backupExistsForOwner, } from "./backup-records";
import { restoreBackupForOwner, } from "./backup-restore";
import { configureBackupScheduling, resetBackupScheduling, scheduleWorldSaveBackup, } from "./backup-scheduler";
import { addStorageResource, listBackups, writeBackup, } from "./external-storage";

const OWNER = "world-owner";
const STATE = JSON.stringify({ grid: { width: 4, height: 4, }, entities: [], },);

let fixture: TestDb;

async function gameStates(chatId: string,): Promise<string[]> {
  const rows = await fixture.db
    .selectFrom("game_states",)
    .select("state",)
    .where("chat_id", "=", chatId,)
    .orderBy("created_at", "desc",)
    .orderBy(sql`rowid`, "desc",)
    .execute();

  return rows.map((row,) => row.state);
}

beforeAll(async () => {
  fixture = await createTestDb();
  await insertUsers(fixture.db, "world-owner", "World Owner", { id: OWNER, },);
  for (const chatId of ["chat-w1", "chat-w2",]) {
    await fixture.db.insertInto("chats",).values({ id: chatId, name: chatId, created_by: OWNER, },).execute();
  }
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
},);

describe("restoreBackupForOwner", () => {
  test("unconfirmed restore is refused with zero writes", async () => {
    await writeBackup(fixture.db, {
      id: "bk-unconfirmed",
      ownerId: OWNER,
      resourceType: "world",
      payload: JSON.stringify({ chatId: "chat-w1", state: STATE, },),
    },);

    const result = await restoreBackupForOwner(fixture.db, {
      ownerId: OWNER,
      backupId: "bk-unconfirmed",
      confirmed: false,
    },);

    expect(result,).toEqual({
      restored: false,
      reason: "recovery requires explicit user confirmation",
      status: 400,
    },);

    expect(await listBackups(fixture.db, OWNER,),).toHaveLength(1,);
    expect(await gameStates("chat-w1",),).toEqual([],);
  });

  test("a scheduler-written world backup names its chat and restores as a new snapshot", async () => {
    await addStorageResource(fixture.db, {
      id: "store-world",
      ownerId: OWNER,
      kind: "s3",
      endpoint: "https://s3.example.com/world",
      secret: "sk-test",
    },);

    configureBackupScheduling({ enabled: true, },);

    try {
      const scheduled = await scheduleWorldSaveBackup(fixture.db, {
        ownerId: OWNER,
        chatId: "chat-w1",
        payload: STATE,
      },);

      expect(scheduled.scheduled,).toBe(true,);

      const [world,] = await listBackups(fixture.db, OWNER, "world",);
      expect(JSON.parse(world!.payload,) as unknown,).toEqual({ chatId: "chat-w1", state: STATE, },);

      const result = await restoreBackupForOwner(fixture.db, {
        ownerId: OWNER,
        backupId: world!.id,
        confirmed: true,
      },);

      expect(result.restored,).toBe(true,);
      expect(await gameStates("chat-w1",),).toEqual([STATE,],);
    } finally {
      resetBackupScheduling();
    }
  });

  test("an invalid game state is refused before any write", async () => {
    const invalid = JSON.stringify({ grid: { width: 0, height: 4, }, entities: [], },);
    await writeBackup(fixture.db, {
      id: "bk-invalid-state",
      ownerId: OWNER,
      resourceType: "world",
      payload: JSON.stringify({ chatId: "chat-w2", state: invalid, },),
    },);

    const result = await restoreBackupForOwner(fixture.db, {
      ownerId: OWNER,
      backupId: "bk-invalid-state",
      confirmed: true,
    },);

    expect(result,).toEqual({
      restored: false,
      reason: "world backup carries an invalid game state",
      status: 422,
    },);

    expect(await gameStates("chat-w2",),).toEqual([],);
  });
});

describe("backupExistsForOwner", () => {
  test("own backup exists; foreign and missing ids answer identically", async () => {
    await writeBackup(fixture.db, {
      id: "bk-probe-owner",
      ownerId: OWNER,
      resourceType: "world",
      payload: "{}",
    },);

    expect(await backupExistsForOwner(fixture.db, OWNER, "bk-probe-owner",),).toBe(true,);
    expect(await backupExistsForOwner(fixture.db, "other-owner", "bk-probe-owner",),).toBe(false,);
    expect(await backupExistsForOwner(fixture.db, OWNER, "bk-missing",),).toBe(false,);
  });
});
