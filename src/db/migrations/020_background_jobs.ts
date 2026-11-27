// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 020_background_jobs — durable rows for the in-memory background job stores.
 *
 * TASK-durable-video-matting-builder-and-export-job-stores-survive-: the four
 * async job stores (video, matting, builder runs, export SSE) are in-memory
 * Maps, so a restart loses every job — status polls return 404 and deferred
 * video jobs never resume. `background_jobs` is the write-through journal:
 * a row exists ONLY while the job is in flight (inserted on create, replaced
 * when the resumable shape changes, deleted on a terminal state), and
 * `payload` snapshots the store's own job record as JSON. The boot sweep in
 * src/services/job-journal-recovery.ts fails or resumes the rows this
 * instance (or no instance) owned, exactly like the other restart sweeps.
 *
 * Nullable `owner_slug`: rows written by a process whose instance identity
 * cannot be resolved stay NULL and remain sweepable by any booting instance.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("background_jobs",)
    .addColumn("id", "text", (col,) => col.primaryKey(),)
    .addColumn("kind", "text", (col,) => col.notNull(),)
    .addColumn("owner_id", "text", (col,) => col.notNull(),)
    .addColumn("owner_slug", "text",)
    .addColumn("status", "text", (col,) => col.notNull(),)
    .addColumn("payload", "text", (col,) => col.notNull().defaultTo("{}",),)
    .addColumn("created_at", "text", (col,) => col.notNull(),)
    .addColumn("updated_at", "text", (col,) => col.notNull(),)
    .addCheckConstraint(
      "ck_background_jobs_kind",
      sql`(kind IN ('video', 'matting', 'builder_run', 'export_sse'))`,
    )
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.dropTable("background_jobs",).execute();
}
