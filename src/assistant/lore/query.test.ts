// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for the lore query service (list / search / ref / get),
 * including the LIKE-metacharacter escaping and the no-scope guards.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { WorldVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertUsers,
  insertWorldLoreEntries,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import {
  containsPattern,
  getLoreEntry,
  getLoreEntryRef,
  listLoreEntries,
  searchLoreEntries,
} from "./query";

describe("lore query service", () => {
  let db: Kysely<DB>;
  let ownerId: string;
  let worldId: string;
  let entryId: string;

  beforeAll(async () => {
    ({ db, } = await createTestDb());
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  beforeEach(async () => {
    for (const table of ["world_lore_entries", "world_members", "worlds", "users",] as const) {
      await db.deleteFrom(table,).execute();
    }

    ownerId = `user-${crypto.randomUUID()}`;
    await insertUsers(db, `owner-${ownerId}`, "Owner", { id: ownerId, },);
    worldId = await insertWorlds(db, ownerId, "Ashfall", { visibility: WorldVisibility.Private, },);
    entryId = await insertWorldLoreEntries(db, worldId, "The gate hums at 100% power_", {
      name: "Ash Gate",
      keys: '["gate"]',
    },);
  },);

  test("listLoreEntries returns world rows in scope", async () => {
    const rows = await listLoreEntries(db, { worldId, },);
    expect(rows.length,).toBe(1,);
    expect(rows[0]?.id,).toBe(entryId,);
    expect(rows[0]?.actor_id,).toBeNull();
  });

  test("listLoreEntries with no scope returns nothing", async () => {
    expect(await listLoreEntries(db, {},),).toEqual([],);
  });

  test("searchLoreEntries escapes LIKE metacharacters", async () => {
    // Literal `100% power_` exists and must be found.
    const hit = await searchLoreEntries(db, { worldId, query: "100% power_", },);
    expect(hit.length,).toBe(1,);
    // `1% p` would match through a WILDCARD % ("1", any, "% p" — the row's
    // "100% p"); escaping keeps % literal, so nothing matches.
    expect(await searchLoreEntries(db, { worldId, query: "1% p", },),).toEqual([],);
  });

  test("searchLoreEntries matches keys and requires a scope", async () => {
    const byKey = await searchLoreEntries(db, { worldId, query: "gate", },);
    expect(byKey.length,).toBe(1,);
    expect(await searchLoreEntries(db, { query: "gate", },),).toEqual([],);
  });

  test("getLoreEntryRef resolves world rows and misses elsewhere", async () => {
    const ref = await getLoreEntryRef(db, "world", entryId,);
    expect(ref,).toEqual({ id: entryId, world_id: worldId, actor_id: null, },);
    expect(await getLoreEntryRef(db, "actor", entryId,),).toBeNull();
    expect(await getLoreEntryRef(db, "world", "no-such-id",),).toBeNull();
  });

  test("getLoreEntry returns the full projection", async () => {
    const row = await getLoreEntry(db, "world", entryId,);
    expect(row?.content,).toContain("gate hums",);
    expect(row?.name,).toBe("Ash Gate",);
    expect(await getLoreEntry(db, "world", "no-such-id",),).toBeNull();
  });
});

describe("containsPattern", () => {
  test("wraps the literal query in wildcards", () => {
    expect(containsPattern("",),).toBe("%%",);
    expect(containsPattern("gate",),).toBe("%gate%",);
  });

  test("escapes LIKE metacharacters so they match literally", () => {
    expect(containsPattern("100% power_",),).toBe("%100\\% power\\_%",);
    expect(containsPattern("a\\b",),).toBe("%a\\\\b%",);
    expect(containsPattern("a%b_c\\d",),).toBe("%a\\%b\\_c\\\\d%",);
    expect(containsPattern("\\%",),).toBe("%\\\\\\%%",);
  });

  test("preserves unicode and case as-is", () => {
    expect(containsPattern("Café_東京%",),).toBe("%Café\\_東京\\%%",);
  });
});
