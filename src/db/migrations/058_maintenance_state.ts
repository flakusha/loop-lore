// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 058_maintenance_state — last-success markers for catch-up cron jobs.
 *
 * One row per maintenance job. `last_success_at` is written only after a run
 * succeeds, so a missed daily tick is replayed once on the next boot and a
 * completed one is never replayed twice.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("maintenance_state",)
    .addColumn("job_name", "text", (col,) => col.primaryKey(),)
    .addColumn("last_success_at", "text", (col,) => col.notNull(),)
    .addColumn("updated_at", "text", (col,) => col.defaultTo(sql`(datetime('now'))`,).notNull(),)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.dropTable("maintenance_state",).execute();
}
