// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Db, } from "../../db";
import { checkChatOwnership, } from "./chat-ownership";

/**
 * Chainable stand-in for the two reads the helper performs: the `chats`
 * existence probe and the `chat_owners` membership probe.
 * @param rows Row returned per table (undefined = no row).
 */
function stubDb(rows: Record<string, unknown>,): Db {
  const chain = (table: string,) => {
    const builder = {
      select: () => builder,
      where: () => builder,
      executeTakeFirst: async () => rows[table],
    };

    return builder;
  };

  return { selectFrom: (table: string,) => chain(table,), } as unknown as Db;
}

describe("checkChatOwnership", () => {
  test("anonymous caller is allowed only with the admin permission", async () => {
    expect(await checkChatOwnership(stubDb({},), "c1", null, "admin",),).toBe(true,);
    expect(await checkChatOwnership(stubDb({},), "c1", null, "user",),).toBe(false,);
  });

  test("missing chat denies even an owner", async () => {
    expect(await checkChatOwnership(stubDb({},), "c1", "u1", "admin",),).toBe(false,);
  });

  test("existing chat allows the owner row holder", async () => {
    const database = stubDb({ chats: { id: "c1", }, chat_owners: { user_id: "u1", }, },);
    expect(await checkChatOwnership(database, "c1", "u1", "user",),).toBe(true,);
  });

  test("non-owner is denied unless the role is admin", async () => {
    const database = stubDb({ chats: { id: "c1", }, },);
    expect(await checkChatOwnership(database, "c1", "u1", "user",),).toBe(false,);
    expect(await checkChatOwnership(database, "c1", "u1", "admin",),).toBe(true,);
  });
});
