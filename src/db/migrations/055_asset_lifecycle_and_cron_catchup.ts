// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 055_asset_lifecycle_and_cron_catchup — archived asset flag and durable
 * last-success/claim state for daily cron catch-up after boot recovery.
 *
 * `archived_at` is NULL for a live asset and set when an owner (or an admin)
 * archives it. Archived assets stay readable by id but leave the protected
 * set, so the orphan prune and quota eviction can reclaim them; a row with a
 * live `asset_links` reference is never collected.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("assets",)
    .addColumn("archived_at", "text",)
    .execute();

  await database.schema
    .createTable("cron_job_state",)
    .addColumn("name", "text", (col,) => col.primaryKey(),)
    .addColumn("last_success_at", "text",)
    .addColumn("claimed_at", "text",)
    .execute();

  await sql`CREATE INDEX "idx_assets_archived_at" on "assets" ("archived_at")`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX "idx_assets_archived_at"`.execute(database,);
  await database.schema.dropTable("cron_job_state",).execute();
  await database.schema.alterTable("assets",).dropColumn("archived_at",).execute();
}
