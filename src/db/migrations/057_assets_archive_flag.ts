// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 057_assets_archive_flag — lifecycle archive marker for assets.
 *
 * `archived_at` is NULL for a live asset and set when an owner (or an admin)
 * archives it. Archived assets stay readable by id but leave the protected
 * set, so the orphan prune and quota eviction can reclaim them; a row with a
 * live `asset_links` reference is never collected.
 *
 * The column itself is added by 056_asset_lifecycle_and_cron_catchup (gap
 * lane); this migration only adds the lookup index over it.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await sql`CREATE INDEX "idx_assets_archived_at" on "assets" ("archived_at")`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX "idx_assets_archived_at"`.execute(database,);
}
