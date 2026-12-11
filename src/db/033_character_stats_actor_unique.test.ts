// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Final-schema behavior for the 033 character_stats uniqueness key.
 *
 * Concurrent first-ever ensureCharacterStats calls could both pass the
 * read-none check and insert; 033 replaces the non-unique
 * idx_character_stats_actor with uq_character_stats_actor and dedupes
 * pre-existing split-brain rows (earliest survives).
 */
import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";

import { createLogger, } from "../logger";
import { createTestDb, destroyTestDb, } from "../test-utils/create-test-db";
import { createSqliteDialect, } from "./index";
import { getMigrationFiles, } from "./migrate";
import type { DB, } from "./schema";

/** Apply migrations 001–032 only, so 033 backfill runs against pre-fix data. */
async function applyThrough032(database: Kysely<unknown>,): Promise<void> {
  const files = await getMigrationFiles();
  for (const [name, migration,] of Object.entries(files,)) {
    if (name >= "033_character_stats_actor_unique") { break; }
    await migration.up(database,);
  }
}

describe("033 character_stats actor unique (final schema)", () => {
  let raw: Database;
  let db: Kysely<DB>;

  beforeEach(async () => {
    try {
      createLogger({ level: "error", },);
    } catch {
      // Logger already initialized — ignore
    }

    raw = new Database(":memory:",);
    db = new Kysely<DB>({ dialect: createSqliteDialect(raw,), },);
  },);

  afterEach(async () => {
    await db.destroy();
    raw.close();
  },);

  test("uq_character_stats_actor is present after the full chain", async () => {
    const fixture = await createTestDb();
    try {
      const rows = fixture.sqlite
        .query("SELECT name FROM pragma_index_list('character_stats')",)
        .all() as { name: string }[];

      expect(rows.map((r,) => r.name),).toContain("uq_character_stats_actor",);
      expect(rows.map((r,) => r.name),).not.toContain("idx_character_stats_actor",);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("second stats row for the same actor is rejected", async () => {
    await applyThrough032(db as unknown as Kysely<unknown>,);
    const { up, } = await import("./migrations/033_character_stats_actor_unique");
    await up(db as unknown as Kysely<unknown>,);

    await db.insertInto("character_stats",).values({
      id: "s-1",
      actor_id: "dup-actor",
      hp: 10,
      max_hp: 10,
      ac: 10,
    },).execute();

    await expect(
      db.insertInto("character_stats",).values({
        id: "s-2",
        actor_id: "dup-actor",
        hp: 12,
        max_hp: 12,
        ac: 11,
      },).execute(),
    ).rejects.toThrow(/UNIQUE/i,);

    expect(
      await db.selectFrom("character_stats",).select("id",).where("actor_id", "=", "dup-actor",).execute(),
    ).toEqual([{ id: "s-1", },],);
  });

  test("backfill keeps the earliest row and drops extras", async () => {
    await applyThrough032(db as unknown as Kysely<unknown>,);

    await db.insertInto("character_stats",).values({
      id: "s-early",
      actor_id: "split-actor",
      hp: 10,
      max_hp: 10,
      ac: 10,
    },).execute();

    await db.insertInto("character_stats",).values({
      id: "s-late",
      actor_id: "split-actor",
      hp: 20,
      max_hp: 20,
      ac: 12,
    },).execute();

    const { up, } = await import("./migrations/033_character_stats_actor_unique");
    await up(db as unknown as Kysely<unknown>,);

    expect(
      await db.selectFrom("character_stats",).selectAll().where("actor_id", "=", "split-actor",).execute(),
    ).toHaveLength(1,);

    const survivor = await db.selectFrom("character_stats",)
      .select(["id", "hp",],)
      .where("actor_id", "=", "split-actor",)
      .executeTakeFirstOrThrow();

    expect(survivor.id,).toBe("s-early",);
    expect(survivor.hp,).toBe(10,);
  });
});
