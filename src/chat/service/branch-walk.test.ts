// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for walkMessagePath's single recursive-CTE implementation.
 *
 * Pins the exact edge-case semantics that must match the former
 * sequential-loop walk: root-to-tip ordering, cross-chat and dangling
 * parent stops, tip miss, truncation keeping the tip-most rows, exact
 * maxDepth chains, cycle-with-duplicates behaviour, and that the walk
 * issues exactly ONE SQL statement.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { MessageRole, } from "../../db/enums";
import { createSqliteDialect, } from "../../db/index";
import { runMigrations, } from "../../db/migrate";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { walkMessagePath, } from "./branch-helpers";

describe("walkMessagePath (recursive CTE)", () => {
  let tdb: TestDb;
  let ownerId: string;

  /** Fresh chat owned by `ownerId`. */
  async function newChat(): Promise<string> {
    const chatId = randomUUID();
    await insertChats(tdb.db, "walk", ownerId, { id: chatId, type: "direct", mode: "direct", },);
    return chatId;
  }

  /** Insert a message under `parentId` (omitted = chat root); returns its id. */
  async function msg(chatId: string, content: string, parentId?: string,): Promise<string> {
    return insertMessages(
      tdb.db,
      chatId,
      ownerId,
      MessageRole.User,
      content,
      parentId ? { parent_id: parentId, } : undefined,
    );
  }

  /** Insert N messages m0..mN-1 chained root-first via parent_id; returns ids. */
  async function chain(chatId: string, n: number,): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      ids.push(await msg(chatId, `m${i}`, i === 0 ? undefined : ids[i - 1],),);
    }

    return ids;
  }

  beforeAll(async () => {
    createLogger({ level: "error", },);
    tdb = await createTestDb();
    ownerId = randomUUID();
    await insertUsers(tdb.db, `owner-${ownerId}`, "Owner", { id: ownerId, },);
    await insertActors(
      tdb.db,
      "Owner",
      { id: ownerId, user_id: ownerId, owner_id: ownerId, },
    );
  },);

  afterAll(() => {
    destroyTestDb(tdb,);
  },);

  test("linear chain returns root-to-tip order", async () => {
    const chatId = await newChat();
    const ids = await chain(chatId, 5,);
    expect(await walkMessagePath(tdb.db, chatId, ids[4]!,),).toEqual(ids,);
  });

  test("a parent in another chat stops the walk and keeps the suffix", async () => {
    const chatA = await newChat();
    const chatB = await newChat();
    const chainB = await chain(chatB, 3,);
    // chat A's tip points at chat B's root — the walk must refuse the hop.
    const tipA = await insertMessages(
      tdb.db,
      chatA,
      ownerId,
      MessageRole.User,
      "tip-in-a",
      { parent_id: chainB[0], },
    );

    expect(await walkMessagePath(tdb.db, chatA, tipA,),).toEqual([tipA,],);
  });

  test("a dangling parent_id stops the walk and keeps the suffix", async () => {
    const chatId = await newChat();
    await chain(chatId, 3,);
    // A dangling parent_id cannot exist with FKs on; suspend them for the
    // insert only — the walk must stop at the missing row either way.
    tdb.sqlite.exec("PRAGMA foreign_keys = OFF",);
    const tip = await insertMessages(
      tdb.db,
      chatId,
      ownerId,
      MessageRole.User,
      "dangling-tip",
      { parent_id: "no-such-message", },
    );

    tdb.sqlite.exec("PRAGMA foreign_keys = ON",);

    expect(await walkMessagePath(tdb.db, chatId, tip,),).toEqual([tip,],);
  });

  test("missing tip returns an empty path", async () => {
    const chatId = await newChat();
    await chain(chatId, 2,);
    expect(await walkMessagePath(tdb.db, chatId, "no-such-tip",),).toEqual([],);
  });

  test("maxDepth truncation keeps the maxDepth rows nearest the tip", async () => {
    const chatId = await newChat();
    const ids = await chain(chatId, 10,);
    // maxDepth 4 keeps m6..m9 (tip-most), dropping the root-most m0..m5.
    expect(await walkMessagePath(tdb.db, chatId, ids[9]!, 4,),).toEqual(ids.slice(6,),);
  });

  test("a chain exactly maxDepth deep is returned in full", async () => {
    const chatId = await newChat();
    const ids = await chain(chatId, 6,);
    expect(await walkMessagePath(tdb.db, chatId, ids[5]!, 6,),).toEqual(ids,);
  });

  test("maxDepth <= 0 returns an empty path", async () => {
    const chatId = await newChat();
    const ids = await chain(chatId, 2,);
    expect(await walkMessagePath(tdb.db, chatId, ids[1]!, 0,),).toEqual([],);
    expect(await walkMessagePath(tdb.db, chatId, ids[1]!, -3,),).toEqual([],);
  });

  test("a cycle yields maxDepth ids with duplicates (cycles are not detected)", async () => {
    const chatId = await newChat();
    const a = await msg(chatId, "a",);
    const b = await insertMessages(
      tdb.db,
      chatId,
      ownerId,
      MessageRole.User,
      "b",
      { parent_id: a, },
    );
    // Close the loop: a's parent points back at b. Bypass the FK by direct update.

    await tdb.db.updateTable("messages",)
      .set({ parent_id: b, },)
      .where("id", "=", a,)
      .execute();

    const path = await walkMessagePath(tdb.db, chatId, a, 50,);
    expect(path.length,).toBe(50,);
    // `ORDER BY depth DESC` puts the tip-most hop LAST, so the cycle
    // yields [b, a, b, a, ...] (depth 49 = b) — duplicates, never deduped.
    expect(path[0],).toBe(b,);
    expect(path[1],).toBe(a,);
    expect(path[2],).toBe(b,);
    expect(path[49],).toBe(a,);
    expect(new Set(path,).size,).toBe(2,);
  });

  test("the walk issues exactly ONE SQL statement", async () => {
    const chatId = await newChat();
    const ids = await chain(chatId, 8,);

    const statements: string[] = [];
    const countingDb = new Kysely<DB>({
      dialect: createSqliteDialect(tdb.sqlite,),
      log: (event,) => {
        if (event.level === "query") { statements.push(event.query.sql,); }
      },
    },);

    try {
      await runMigrations(countingDb,);
      statements.length = 0; // only count the walk itself
      const path = await walkMessagePath(countingDb, chatId, ids[7]!,);
      expect(path,).toEqual(ids,);
      expect(statements.length,).toBe(1,);
      expect(statements[0],).toContain("WITH RECURSIVE",);
    } finally {
      await countingDb.destroy();
    }
  });
});
