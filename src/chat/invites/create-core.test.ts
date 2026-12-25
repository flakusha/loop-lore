// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/chat/invites/create-core.test.ts — only a real invite-CODE collision may
 * consume a retry. FK/CHECK/other constraint failures must surface unchanged
 * instead of burning five writes and returning a fake code-conflict result.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertChats, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { createInviteRow, } from "./create-core";

const OWNER = "create-invite-owner";
const CHAT = "create-invite-chat";
const WORLD = "create-invite-world";

/** @param table */
function codeConflict(table: string,): Error {
  return new Error(`UNIQUE constraint failed: ${table}.code`,);
}

/** @param failOnAttempt */
function stubDb(failOnAttempt: (attempt: number,) => Error | null,) {
  let inserts = 0;
  let inserted: Record<string, unknown> | null = null;
  const database = {
    insertInto: () => ({
      values: (row: Record<string, unknown>,) => ({
        execute: async () => {
          inserts++;
          const error = failOnAttempt(inserts,);
          if (error) { throw error; }
          inserted = row;
        },
      }),
    }),
    selectFrom: () => {
      const chain = {
        selectAll: () => chain,
        where: () => chain,
        executeTakeFirst: async () => inserted,
      };

      return chain;
    },
  } as unknown as Kysely<DB>;

  return { database, inserts: () => inserts, };
}

/** @param promise */
async function expectCaught(promise: Promise<unknown>,): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }

  return undefined;
}

describe("createInviteRow — constraint classification", () => {
  test("FOREIGN KEY failure propagates after a single insert", async () => {
    const fkError = new Error("FOREIGN KEY constraint failed",);
    const { database, inserts, } = stubDb(() => fkError);

    const caught = await expectCaught(createInviteRow({
      database,
      table: "chat_invites",
      input: { createdBy: OWNER, },
      resolveScope: () => CHAT,
    },),);

    expect(caught,).toBe(fkError,);
    expect(inserts(),).toBe(1,);
  });

  test("other constraint failure propagates after a single insert", async () => {
    const checkError = new Error("CHECK constraint failed: invite_max_uses",);
    const { database, inserts, } = stubDb(() => checkError);

    const caught = await expectCaught(createInviteRow({
      database,
      table: "chat_invites",
      input: { createdBy: OWNER, },
      resolveScope: () => CHAT,
    },),);

    expect(caught,).toBe(checkError,);
    expect(inserts(),).toBe(1,);
  });

  test("a code collision retries until an insert succeeds", async () => {
    const { database, inserts, } = stubDb((attempt,) => attempt < 3 ? codeConflict("chat_invites",) : null);
    const result = await createInviteRow({
      database,
      table: "chat_invites",
      input: { createdBy: OWNER, },
      resolveScope: () => CHAT,
    },);

    expect(result.ok,).toBe(true,);
    expect(inserts(),).toBe(3,);
  });

  test("five code collisions still report the intended conflict", async () => {
    const { database, inserts, } = stubDb(() => codeConflict("world_invites",));
    const result = await createInviteRow({
      database,
      table: "world_invites",
      input: { createdBy: OWNER, },
      resolveScope: () => WORLD,
    },);

    expect(result,).toEqual({
      ok: false,
      error: { code: "conflict", message: "Failed to generate a unique code", },
    },);

    expect(inserts(),).toBe(5,);
  });
});

describe("createInviteRow — real schema error token", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    ({ db, } = await createTestDb());
    await insertUsers(db, OWNER, "Create Owner", { id: OWNER, },);
    await insertChats(db, "Create Chat", OWNER, { id: CHAT, },);
    await insertWorlds(db, OWNER, "Create World", { id: WORLD, },);
  },);

  afterEach(async () => {
    await db.destroy();
  },);

  test("both invite tables report UNIQUE constraint failed: <table>.code", async () => {
    const chatInvite = {
      id: "inv-chat",
      code: "TAKEN001",
      chat_id: CHAT,
      created_by: OWNER,
      expires_at: null,
      max_uses: null,
      uses: 0,
      status: "active",
    };

    const worldInvite = {
      id: "inv-world",
      code: "TAKEN002",
      world_id: WORLD,
      created_by: OWNER,
      expires_at: null,
      max_uses: null,
      uses: 0,
      status: "active",
    };

    await db.insertInto("chat_invites",).values(chatInvite as never,).execute();
    await db.insertInto("world_invites",).values(worldInvite as never,).execute();

    const chatError = await expectCaught(
      db.insertInto("chat_invites",).values({ ...chatInvite, id: "inv-chat-dup", } as never,).execute(),
    );

    const worldError = await expectCaught(
      db.insertInto("world_invites",).values({ ...worldInvite, id: "inv-world-dup", } as never,).execute(),
    );

    expect(chatError instanceof Error ? chatError.message : "",).toBe("UNIQUE constraint failed: chat_invites.code",);
    expect(worldError instanceof Error ? worldError.message : "",).toBe(
      "UNIQUE constraint failed: world_invites.code",
    );
  });
});
