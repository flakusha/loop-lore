// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Final-schema behavior for the 034 intimacy global-pair uniqueness key.
 *
 * SQLite treats NULLs as distinct in UNIQUE constraints, so the 004 table
 * constraint never fired for NULL-world (global) pairs. 034 adds the
 * partial index uq_intimacy_actor_target_global and dedupes pre-existing
 * global duplicates (earliest survives). NULL world_id stays the GLOBAL
 * scope — no sentinel rewrite.
 */
import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";

import { createLogger, } from "../logger";
import { createTestDb, destroyTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertUsers, insertWorlds, } from "../test-utils/insert-helpers";
import { createSqliteDialect, } from "./index";
import { getMigrationFiles, } from "./migrate";
import type { DB, } from "./schema";

/** Apply migrations 001–033 only, so 034 backfill runs against pre-fix data. */
async function applyThrough033(database: Kysely<unknown>,): Promise<void> {
  const files = await getMigrationFiles();
  for (const [name, migration,] of Object.entries(files,)) {
    if (name >= "034_character_intimacy_global_unique") { break; }
    await migration.up(database,);
  }
}

const NOW = "2032-01-01T00:00:00.000Z";

async function seedActors(database: Kysely<DB>,): Promise<void> {
  const ownerId = await insertUsers(database, "racer-owner", "Racer Owner", { id: "racer-user", },);
  await insertWorlds(database, ownerId, "Racer World", { id: "world-1", },);
  await insertActors(database, "Racer A", { id: "racer-a", } as never,);
  await insertActors(database, "Racer B", { id: "racer-b", } as never,);
}

async function insertPair(
  database: Kysely<DB>,
  id: string,
  worldId: string | null,
): Promise<void> {
  await database.insertInto("character_intimacy",).values({
    id,
    actor_id: "racer-a",
    target_actor_id: "racer-b",
    world_id: worldId,
    score: 0,
    action_history: "[]",
    unlocked_thresholds: "[]",
    created_at: NOW,
    updated_at: NOW,
  },).execute();
}

describe("034 intimacy global-pair unique (final schema)", () => {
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

  test("global partial unique index is present after the full chain", async () => {
    const fixture = await createTestDb();
    try {
      const rows = fixture.sqlite
        .query("SELECT name, partial FROM pragma_index_list('character_intimacy')",)
        .all() as { name: string; partial: number }[];

      const found = rows.find((r,) => r.name === "uq_intimacy_actor_target_global");
      expect(found, "NULL-world partial index",).toBeDefined();
      expect(found!.partial,).toBe(1,);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("second global pair for the same actors is rejected", async () => {
    const fixture = await createTestDb();
    try {
      await seedActors(fixture.db,);
      await insertPair(fixture.db, "p-1", null,);
      await expect(insertPair(fixture.db, "p-2", null,),).rejects.toThrow(/UNIQUE/i,);
      expect(
        await fixture.db.selectFrom("character_intimacy",).select("id",)
          .where("actor_id", "=", "racer-a",).execute(),
      ).toEqual([{ id: "p-1", },],);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("world-bound duplicates stay rejected and global/world rows coexist", async () => {
    const fixture = await createTestDb();
    try {
      await seedActors(fixture.db,);
      await insertPair(fixture.db, "p-global", null,);
      await insertPair(fixture.db, "p-world", "world-1",);
      await expect(insertPair(fixture.db, "p-world-dup", "world-1",),).rejects.toThrow(/UNIQUE/i,);
      expect(
        await fixture.db.selectFrom("character_intimacy",).select("id",).execute(),
      ).toHaveLength(2,);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("backfill keeps the earliest global row and drops extras", async () => {
    await applyThrough033(db as unknown as Kysely<unknown>,);
    await seedActors(db,);
    await insertPair(db, "p-early", null,);
    await insertPair(db, "p-late", null,);
    // World-bound rows are untouched by the global backfill.
    await insertPair(db, "p-world", "world-1",);

    const { up, } = await import("./migrations/034_character_intimacy_global_unique");
    await up(db as unknown as Kysely<unknown>,);

    const rows = await db.selectFrom("character_intimacy",).select("id",)
      .where("actor_id", "=", "racer-a",).execute();

    expect(rows.map((r,) => r.id).sort(),).toEqual(["p-early", "p-world",],);
  });
});
