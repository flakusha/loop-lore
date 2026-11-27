// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 019_restart_sweep_owner_slug — instance ownership for boot restart sweeps.
 *
 * TASK-instance-scoped-restart-sweeps-for-multi-instance-deployment: on a
 * database shared by several processes, a booting instance must fail only
 * its own in-flight rows (and ownerless rows written before owner scoping
 * or by a process without a stable identity). Every writer that moves a row
 * into an in-flight state stamps `owner_slug` with the instance slug from
 * `resolveInstanceSlugOrNull()`; the boot sweeps in src filter on it the
 * same way the harness queue already does (`harness_queue_turns.owner_slug`).
 *
 * Nullable text: rows written before this migration (and rows written by a
 * process whose slug cannot be resolved) stay NULL and remain sweepable.
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  // One ADD COLUMN per alterTable — SQLite does not support multi-column
  // ALTER TABLE.
  await database.schema
    .alterTable("generation_attempts",)
    .addColumn("owner_slug", "text",)
    .execute();

  await database.schema
    .alterTable("request_results",)
    .addColumn("owner_slug", "text",)
    .execute();

  await database.schema
    .alterTable("scenario_fragments",)
    .addColumn("owner_slug", "text",)
    .execute();

  await database.schema
    .alterTable("generation_jobs",)
    .addColumn("owner_slug", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("generation_attempts",)
    .dropColumn("owner_slug",)
    .execute();

  await database.schema
    .alterTable("request_results",)
    .dropColumn("owner_slug",)
    .execute();

  await database.schema
    .alterTable("scenario_fragments",)
    .dropColumn("owner_slug",)
    .execute();

  await database.schema
    .alterTable("generation_jobs",)
    .dropColumn("owner_slug",)
    .execute();
}
