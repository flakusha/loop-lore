// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";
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
  test("043 up/down applies, rolls back and reapplies", async () => {
    const { db, sqlite, } = fresh();
    try {
      await up(db as unknown as Kysely<unknown>,);
      expect(tableExists(sqlite, "pending_messages",),).toBe(true,);
      await down(db as unknown as Kysely<unknown>,);
      expect(tableExists(sqlite, "pending_messages",),).toBe(false,);
      await up(db as unknown as Kysely<unknown>,);
      expect(tableExists(sqlite, "pending_messages",),).toBe(true,);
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
});
