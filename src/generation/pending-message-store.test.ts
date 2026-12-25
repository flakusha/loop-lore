// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";
import { mkdtempSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { createSqliteDialect, } from "../db/index";
import { down, up, } from "../db/migrations/043_pending_messages";
import type { DB, } from "../db/schema";
import { AskUserContract, type PendingAsk, } from "./ask-user";
import {
  deletePendingMessage,
  hydratePendingMessages,
  insertPendingMessage,
  listPendingMessages,
} from "./pending-message-store";

function fresh() {
  const sqlite = new Database(":memory:",);
  const db = new Kysely<DB>({ dialect: createSqliteDialect(sqlite,), },);
  return { db, sqlite, };
}

function tableExists(sqlite: Database, name: string,): boolean {
  return sqlite
    .query("SELECT name FROM sqlite_master WHERE type='table' AND name=?",)
    .all(name,).length > 0;
}

const FIRST: PendingAsk = {
  askId: "a-1",
  chatId: "chat-1",
  question: "Which path?",
  attemptId: "att-1",
  createdAt: "2026-12-13T00:00:00.000Z",
};

const SECOND: PendingAsk = {
  askId: "a-2",
  chatId: "chat-2",
  question: "Stay?",
  attemptId: null,
  createdAt: "2026-12-13T00:01:00.000Z",
};

describe("pending-message store", () => {
  test("043 up/down applies, rolls back and reapplies with exact row values", async () => {
    const { db, sqlite, } = fresh();
    try {
      await up(db as unknown as Kysely<unknown>,);
      expect(tableExists(sqlite, "pending_messages",),).toBe(true,);
      await down(db as unknown as Kysely<unknown>,);
      expect(tableExists(sqlite, "pending_messages",),).toBe(false,);
      await up(db as unknown as Kysely<unknown>,);
      expect(tableExists(sqlite, "pending_messages",),).toBe(true,);

      await insertPendingMessage(db, FIRST,);
      await insertPendingMessage(db, SECOND,);
      const rows = sqlite
        .query(
          "SELECT chat_id, ask_id, question, attempt_id, created_at FROM pending_messages ORDER BY created_at ASC",
        )
        .all();

      expect(rows,).toEqual([
        {
          chat_id: FIRST.chatId,
          ask_id: FIRST.askId,
          question: FIRST.question,
          attempt_id: FIRST.attemptId,
          created_at: FIRST.createdAt,
        },
        {
          chat_id: SECOND.chatId,
          ask_id: SECOND.askId,
          question: SECOND.question,
          attempt_id: SECOND.attemptId,
          created_at: SECOND.createdAt,
        },
      ],);

      // chat_id is the PK: a second row for the same chat must be rejected.
      await expect(insertPendingMessage(db, { ...FIRST, askId: "duplicate", },),).rejects.toThrow();
    } finally {
      await db.destroy();
      sqlite.close();
    }
  });

  test("insert/list/delete roundtrip and boot hydration", async () => {
    const { db, sqlite, } = fresh();
    try {
      await up(db as unknown as Kysely<unknown>,);
      await insertPendingMessage(db, FIRST,);
      await insertPendingMessage(db, SECOND,);
      expect(await listPendingMessages(db,),).toEqual([FIRST, SECOND,],);

      const restored = new AskUserContract();
      expect(await hydratePendingMessages(db, restored,),).toBe(2,);
      expect(restored.pendingMessageState("chat-1",).pending,).toMatchObject({
        askId: "a-1",
        question: "Which path?",
      },);

      expect(restored.pendingMessageState("chat-2",).pending,).toMatchObject({ askId: "a-2", },);
      expect(restored.drainOutbox(),).toEqual([],);

      await deletePendingMessage(db, "chat-1",);
      expect(await listPendingMessages(db,),).toEqual([SECOND,],);
    } finally {
      await db.destroy();
      sqlite.close();
    }
  });

  test("file-backed rows survive a reopen and hydrate a fresh contract", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pending-message-",),);
    const path = join(dir, "pending.sqlite",);
    try {
      const first = new Database(path,);
      const db = new Kysely<DB>({ dialect: createSqliteDialect(first,), },);
      await up(db as unknown as Kysely<unknown>,);
      await insertPendingMessage(db, FIRST,);
      await insertPendingMessage(db, SECOND,);
      await db.destroy();
      first.close();

      const reopenedSqlite = new Database(path,);
      const reopened = new Kysely<DB>({ dialect: createSqliteDialect(reopenedSqlite,), },);
      try {
        expect(await listPendingMessages(reopened,),).toEqual([FIRST, SECOND,],);
        const restored = new AskUserContract();
        expect(await hydratePendingMessages(reopened, restored,),).toBe(2,);
        expect(restored.pendingFor(FIRST.chatId,),).toEqual(FIRST,);
        expect(restored.pendingFor(SECOND.chatId,),).toEqual(SECOND,);
        expect(restored.drainOutbox(),).toEqual([],);
      } finally {
        await reopened.destroy();
        reopenedSqlite.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, },);
    }
  });
});
