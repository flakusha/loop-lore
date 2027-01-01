// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// POST /api/v1/settings/backups/:id/restore through the real handler and an
// in-memory DB: a restore really re-applies the backed-up rows, every refusal
// leaves the DB untouched, and a failure mid-apply rolls the whole restore back.
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { sql, } from "kysely";
import { writeBackup, } from "../../resource/external-storage";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { handleBackupRestore, } from "./quota-state";

const STATE = JSON.stringify({ grid: { width: 4, height: 4, }, entities: [], },);
const LATER_STATE = JSON.stringify({ grid: { width: 9, height: 9, }, entities: [], },);

interface MessageRow {
  id: string;
  content: string;
}

interface AppliedRow {
  inserted: number;
  updated: number;
}

let fixture: TestDb;

async function seedChat(chatId: string, ownerId: string,): Promise<void> {
  await fixture.db.insertInto("chats",).values({ id: chatId, name: chatId, created_by: ownerId, },).execute();
}

async function seedMessage(id: string, chatId: string, content: string,): Promise<void> {
  await fixture.db
    .insertInto("messages",)
    .values({ id, chat_id: chatId, actor_id: "actor-1", role: "user", content, },)
    .execute();
}

async function messagesOf(chatId: string,): Promise<MessageRow[]> {
  return fixture.db
    .selectFrom("messages",)
    .select(["id", "content",],)
    .where("chat_id", "=", chatId,)
    .orderBy("id",)
    .execute();
}

async function backupCount(ownerId: string,): Promise<number> {
  const rows = await fixture.db
    .selectFrom("backup_records",)
    .select("id",)
    .where("owner_id", "=", ownerId,)
    .execute();

  return rows.length;
}

function chatPayload(chatId: string, messages: MessageRow[],): string {
  return JSON.stringify({
    chatId,
    messages: messages.map((m,) => ({ id: m.id, actor_id: "actor-1", role: "user", content: m.content, })),
  },);
}

async function restore(backupId: string, userId: string,): Promise<Response> {
  return handleBackupRestore({ confirm: true, }, backupId, fixture.db, userId, "user",);
}

beforeAll(async () => {
  fixture = await createTestDb();
  await insertUsers(fixture.db, "owner", "Owner", { id: "owner-1", },);
  await insertUsers(fixture.db, "other", "Other", { id: "owner-2", },);
  await fixture.db.insertInto("actors",).values({ id: "actor-1", display_name: "Actor", },).execute();
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
},);

describe("handleBackupRestore", () => {
  test("owner restore re-applies the backed-up messages and keeps later rows", async () => {
    await seedChat("chat-1", "owner-1",);
    await seedMessage("m1", "chat-1", "one",);
    await seedMessage("m2", "chat-1", "two",);
    await writeBackup(fixture.db, {
      id: "bk-chat-1",
      ownerId: "owner-1",
      resourceType: "chat",
      payload: chatPayload("chat-1", [{ id: "m1", content: "one", }, { id: "m2", content: "two", },],),
    },);

    await fixture.db.updateTable("messages",).set({ content: "edited", metadata: '{"kept":true}', },).where(
      "id",
      "=",
      "m1",
    ).execute();

    await fixture.db.deleteFrom("messages",).where("id", "=", "m2",).execute();
    await seedMessage("m3", "chat-1", "three",);

    const res = await restore("bk-chat-1", "owner-1",);

    expect(res.status,).toBe(200,);
    const body = await res.json() as { restored: boolean; resourceId: string; applied: Record<string, AppliedRow> };
    expect(body.restored,).toBe(true,);
    expect(body.resourceId,).toBe("chat-1",);
    expect(body.applied,).toEqual({ messages: { inserted: 1, updated: 1, }, },);
    expect(await messagesOf("chat-1",),).toEqual([
      { id: "m1", content: "one", },
      { id: "m2", content: "two", },
      { id: "m3", content: "three", },
    ],);

    const m1 = await fixture.db
      .selectFrom("messages",)
      .select("metadata",)
      .where("id", "=", "m1",)
      .executeTakeFirst();

    expect(m1?.metadata,).toBe('{"kept":true}',);

    const audit = await fixture.db
      .selectFrom("backup_records",)
      .select("payload",)
      .where("owner_id", "=", "owner-1",)
      .where("id", "!=", "bk-chat-1",)
      .execute();

    expect(audit,).toHaveLength(1,);
    expect(JSON.parse(audit[0]!.payload,) as unknown,).toEqual({
      restoredFrom: "bk-chat-1",
      resourceId: "chat-1",
      applied: { messages: { inserted: 1, updated: 1, }, },
    },);
  });

  test("unknown backup is 404", async () => {
    const res = await restore("bk-nope", "owner-1",);
    expect(res.status,).toBe(404,);
  });

  test("a stale server_hash never blocks a sound restore", async () => {
    await seedChat("chat-2", "owner-1",);
    await writeBackup(fixture.db, {
      id: "bk-chat-2",
      ownerId: "owner-1",
      resourceType: "chat",
      payload: chatPayload("chat-2", [],),
    },);

    await fixture.db.updateTable("backup_records",).set({ server_hash: "stale", },).where("id", "=", "bk-chat-2",)
      .execute();

    const res = await restore("bk-chat-2", "owner-1",);

    expect(res.status,).toBe(200,);
    const body = await res.json() as { applied: Record<string, AppliedRow> };
    expect(body.applied,).toEqual({ messages: { inserted: 0, updated: 0, }, },);
  });

  test("non-owner restore is a 4xx that changes nothing", async () => {
    await seedChat("chat-3", "owner-2",);
    await seedMessage("m4", "chat-3", "four",);
    await writeBackup(fixture.db, {
      id: "bk-chat-3",
      ownerId: "owner-2",
      resourceType: "chat",
      payload: chatPayload("chat-3", [{ id: "m4", content: "four", },],),
    },);

    await fixture.db.updateTable("messages",).set({ content: "edited", },).where("id", "=", "m4",).execute();

    const res = await restore("bk-chat-3", "owner-1",);

    expect(res.status,).toBeGreaterThanOrEqual(400,);
    expect(res.status,).toBeLessThan(500,);
    expect(await messagesOf("chat-3",),).toEqual([{ id: "m4", content: "edited", },],);
    expect(await backupCount("owner-2",),).toBe(1,);
  });

  test("tampered payload is refused with 409 and changes nothing", async () => {
    await seedChat("chat-4", "owner-1",);
    await seedMessage("m5", "chat-4", "five",);
    await writeBackup(fixture.db, {
      id: "bk-chat-4",
      ownerId: "owner-1",
      resourceType: "chat",
      payload: chatPayload("chat-4", [{ id: "m5", content: "five", },],),
    },);

    await fixture.db.updateTable("messages",).set({ content: "edited", },).where("id", "=", "m5",).execute();
    await fixture.db
      .updateTable("backup_records",)
      .set({ payload: chatPayload("chat-4", [{ id: "m5", content: "forged", },],), },)
      .where("id", "=", "bk-chat-4",)
      .execute();

    const before = await backupCount("owner-1",);

    const res = await restore("bk-chat-4", "owner-1",);

    expect(res.status,).toBe(409,);
    expect(await messagesOf("chat-4",),).toEqual([{ id: "m5", content: "edited", },],);
    expect(await backupCount("owner-1",),).toBe(before,);
  });

  test("a failure mid-apply rolls the whole restore back", async () => {
    await seedChat("chat-5", "owner-1",);
    await seedMessage("m6", "chat-5", "six",);
    await seedMessage("m7", "chat-5", "seven",);
    await writeBackup(fixture.db, {
      id: "bk-chat-5",
      ownerId: "owner-1",
      resourceType: "chat",
      payload: chatPayload("chat-5", [{ id: "m6", content: "six", }, { id: "m7", content: "seven", },],),
    },);

    await fixture.db.updateTable("messages",).set({ content: "edited", },).where("id", "=", "m6",).execute();
    await fixture.db.deleteFrom("messages",).where("id", "=", "m7",).execute();
    const before = await backupCount("owner-1",);
    fixture.sqlite.exec(
      "CREATE TRIGGER block_restore BEFORE INSERT ON messages WHEN NEW.id = 'm7' " +
        "BEGIN SELECT RAISE(ABORT, 'injected'); END",
    );

    try {
      const res = await restore("bk-chat-5", "owner-1",);
      expect(res.status,).toBe(500,);
      expect(await messagesOf("chat-5",),).toEqual([{ id: "m6", content: "edited", },],);
      expect(await backupCount("owner-1",),).toBe(before,);
    } finally {
      fixture.sqlite.exec("DROP TRIGGER block_restore",);
    }
  });

  test("world restore appends the backed-up snapshot as the newest game state", async () => {
    await seedChat("chat-6", "owner-1",);
    await writeBackup(fixture.db, {
      id: "bk-world-1",
      ownerId: "owner-1",
      resourceType: "world",
      payload: JSON.stringify({ chatId: "chat-6", state: STATE, },),
    },);

    await fixture.db.insertInto("game_states",).values({ chat_id: "chat-6", state: LATER_STATE, },).execute();

    const res = await restore("bk-world-1", "owner-1",);

    expect(res.status,).toBe(200,);
    const body = await res.json() as { applied: Record<string, AppliedRow> };
    expect(body.applied,).toEqual({ game_states: { inserted: 1, updated: 0, }, },);

    const states = await fixture.db
      .selectFrom("game_states",)
      .select("state",)
      .where("chat_id", "=", "chat-6",)
      .orderBy("created_at", "desc",)
      .orderBy(sql`rowid`, "desc",)
      .execute();

    expect(states.map((row,) => row.state),).toEqual([STATE, LATER_STATE,],);
  });

  test("a target chat the backup owner does not own is refused and untouched", async () => {
    await seedChat("chat-7", "owner-2",);
    await seedMessage("m8", "chat-7", "eight",);
    await writeBackup(fixture.db, {
      id: "bk-chat-6",
      ownerId: "owner-1",
      resourceType: "chat",
      payload: chatPayload("chat-7", [{ id: "m8", content: "hijack", },],),
    },);

    const res = await restore("bk-chat-6", "owner-1",);

    expect(res.status,).toBe(409,);
    expect(await messagesOf("chat-7",),).toEqual([{ id: "m8", content: "eight", },],);
  });

  test("a backed-up message id living in another chat is never overwritten", async () => {
    await seedChat("chat-8", "owner-1",);
    await writeBackup(fixture.db, {
      id: "bk-chat-7",
      ownerId: "owner-1",
      resourceType: "chat",
      payload: chatPayload("chat-8", [{ id: "m8", content: "hijack", },],),
    },);

    const res = await restore("bk-chat-7", "owner-1",);

    expect(res.status,).toBe(422,);
    expect(await messagesOf("chat-7",),).toEqual([{ id: "m8", content: "eight", },],);
    expect(await messagesOf("chat-8",),).toEqual([],);
  });

  test("a deleted target chat is 409: the backup cannot recreate it", async () => {
    await writeBackup(fixture.db, {
      id: "bk-chat-8",
      ownerId: "owner-1",
      resourceType: "chat",
      payload: chatPayload("chat-gone", [{ id: "m9", content: "nine", },],),
    },);

    const res = await restore("bk-chat-8", "owner-1",);

    expect(res.status,).toBe(409,);
    expect(await messagesOf("chat-gone",),).toEqual([],);
  });

  test("payloads without restorable content are 422 and write nothing", async () => {
    const cases: Array<{ id: string; resourceType: string; payload: string }> = [
      {
        id: "bk-audit",
        resourceType: "chat",
        payload: JSON.stringify({ restoredFrom: "bk-chat-1", resourceId: "chat-1", },),
      },
      { id: "bk-db", resourceType: "db", payload: JSON.stringify({ kind: "db-snapshot", },), },
      { id: "bk-asset", resourceType: "asset", payload: JSON.stringify({ assetId: "a-1", storagePath: "/tmp/a", },), },
      { id: "bk-world-legacy", resourceType: "world", payload: STATE, },
      { id: "bk-chat-bare", resourceType: "chat", payload: JSON.stringify({ chatId: "chat-1", },), },
      { id: "bk-lore", resourceType: "lore", payload: JSON.stringify({ loreId: "l-1", entries: [], },), },
    ];

    for (const entry of cases) {
      await writeBackup(fixture.db, {
        id: entry.id,
        ownerId: "owner-2",
        resourceType: entry.resourceType,
        payload: entry.payload,
      },);
    }

    const before = await backupCount("owner-2",);

    for (const entry of cases) {
      const res = await restore(entry.id, "owner-2",);
      expect(res.status,).toBe(422,);
    }

    expect(await backupCount("owner-2",),).toBe(before,);
    expect(await messagesOf("chat-1",),).toHaveLength(3,);
  });
});
