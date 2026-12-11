// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 026_harness_queue_turn_deadline — carry an absolute admission deadline on a
 * queued harness turn. Nullable: a row without one never expires, so existing
 * rows and every caller that supplies no deadline keep the plain
 * priority-then-FIFO admission of migration 023. The claim reads the column
 * and fails an expired turn `deadline_expired` instead of running it.
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  // One ADD COLUMN per alterTable — SQLite does not support multi-column
  // ALTER TABLE.
  await database.schema
    .alterTable("harness_queue_turns",)
    .addColumn("deadline_at", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("harness_queue_turns",)
    .dropColumn("deadline_at",)
    .execute();
}
