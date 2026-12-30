// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { listInviteRows, } from "./list-core";

function fakeDb(table: "chat_invites" | "world_invites", rows: unknown[],) {
  const calls: Record<string, unknown>[] = [];
  const q = {
    selectAll() {
      calls.push({ kind: "selectAll", },);
      return q;
    },
    where(col: string, op: string, val: unknown,) {
      calls.push({ kind: "where", col, op, val, },);
      return q;
    },
    orderBy(col: string, dir: string,) {
      calls.push({ kind: "orderBy", col, dir, },);
      return q;
    },
    execute() {
      calls.push({ kind: "execute", },);
      return Promise.resolve(rows,);
    },
  };

  const db = {
    selectFrom(t: string,) {
      calls.push({ kind: "selectFrom", table: t, },);
      if (t !== table) { throw new Error(`wrong table: ${t}`,); }
      return q;
    },
  };

  return { calls, db: db as never, };
}

describe("listInviteRows", () => {
  test("lists chat invites by chat_id newest-first", async () => {
    const { db, calls, } = fakeDb("chat_invites", [{ id: "i1", },],);
    const out = await (listInviteRows as (db: never, table: "chat_invites", scopeId: string,) => Promise<unknown[]>)(
      db,
      "chat_invites",
      "chat-1",
    );

    expect(out,).toEqual([{ id: "i1", },],);
    expect(calls,).toEqual([
      { kind: "selectFrom", table: "chat_invites", },
      { kind: "selectAll", },
      { kind: "where", col: "chat_id", op: "=", val: "chat-1", },
      { kind: "orderBy", col: "created_at", dir: "desc", },
      { kind: "execute", },
    ],);
  });

  test("lists world invites by world_id newest-first", async () => {
    const { db, calls, } = fakeDb("world_invites", [{ id: "i2", },],);
    const out = await (listInviteRows as (db: never, table: "world_invites", scopeId: string,) => Promise<unknown[]>)(
      db,
      "world_invites",
      "world-1",
    );

    expect(out,).toEqual([{ id: "i2", },],);
    expect(calls[2],).toEqual({ kind: "where", col: "world_id", op: "=", val: "world-1", },);
  });
});
