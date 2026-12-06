// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 034_character_intimacy_global_unique — NULL-world pairs get a real key.
 *
 * Repo convention keeps NULL world_id as the GLOBAL scope (write-safety
 * contract: an omitted world must not touch an arbitrary world row), so
 * the fix is deliberately NOT a NOT NULL rewrite — that would force every
 * reader onto a sentinel. SQLite treats NULLs as distinct in UNIQUE
 * constraints, so the 004 table constraint uq_intimacy_actor_target_world
 * never fired for global pairs and concurrent first-touch getPair calls
 * double-inserted. One partial index closes the NULL half (same shape as
 * the actor_story_points global/world_set pair in 003); the world-bound
 * half stays covered by the table constraint. The backfill keeps the
 * earliest row per global pair (MIN(rowid) = first inserted).
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await sql`DELETE FROM "character_intimacy"
    WHERE "world_id" IS NULL AND rowid NOT IN (
      SELECT MIN(rowid) FROM "character_intimacy"
      WHERE "world_id" IS NULL
      GROUP BY "actor_id", "target_actor_id"
    )`.execute(database,);

  // raw index: uq_intimacy_actor_target_global
  await sql`CREATE UNIQUE INDEX "uq_intimacy_actor_target_global"
    on "character_intimacy" ("actor_id", "target_actor_id")
    WHERE "world_id" IS NULL
  `.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX "uq_intimacy_actor_target_global"`.execute(database,);
}
