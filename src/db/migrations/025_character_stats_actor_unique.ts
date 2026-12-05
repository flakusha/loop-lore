// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 025_character_stats_actor_unique — one stats row per actor.
 *
 * Concurrent first-ever ensureCharacterStats calls could both pass the
 * read-none check and insert (split brain): nothing constrained actor_id.
 * The backfill keeps the earliest row per actor (MIN(rowid) = first
 * inserted) and drops extras with no ledger rewrite — xp_ledger keys on
 * actor_id, not the stats row id, so the audit trail stays intact and
 * replay re-applies onto the surviving row. Any XP banked on a dropped
 * duplicate is discarded with it; the survivor keeps its own values.
 *
 * The pre-existing non-unique idx_character_stats_actor is replaced by the
 * unique index (same lookup shape, now enforcing) so the migration
 * duplicate-index gate stays green.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await sql`DELETE FROM "character_stats"
    WHERE rowid NOT IN (
      SELECT MIN(rowid) FROM "character_stats" GROUP BY "actor_id"
    )`.execute(database,);

  await sql`DROP INDEX "idx_character_stats_actor"`.execute(database,);

  // raw index: uq_character_stats_actor
  await sql`CREATE UNIQUE INDEX "uq_character_stats_actor" on "character_stats" ("actor_id")`
    .execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX "uq_character_stats_actor"`.execute(database,);

  // raw index: idx_character_stats_actor
  await sql`CREATE INDEX "idx_character_stats_actor" on "character_stats" ("actor_id")`
    .execute(database,);
}
