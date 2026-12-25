// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 056_asset_lifecycle_and_cron_catchup — archived asset flag and durable
 * last-success/claim state for daily cron catch-up after boot recovery.
 */
import type { Kysely, } from "kysely";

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
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.dropTable("cron_job_state",).execute();
  await database.schema.alterTable("assets",).dropColumn("archived_at",).execute();
}
