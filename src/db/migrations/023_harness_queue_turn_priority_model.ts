// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 023_harness_queue_turn_priority_model — carry urgency and model override on
 * a queued harness turn. Both fields are persisted on the row so a claim can
 * order by `priority DESC, created_at ASC` and the dispatch can read exactly
 * what the enqueuer asked for. Existing rows keep priority 0 (plain FIFO) and
 * no model override.
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  // One ADD COLUMN per alterTable — SQLite does not support multi-column
  // ALTER TABLE.
  await database.schema
    .alterTable("harness_queue_turns",)
    .addColumn("requested_model", "text",)
    .execute();

  await database.schema
    .alterTable("harness_queue_turns",)
    .addColumn("priority", "integer", (column,) => column.notNull().defaultTo(0,),)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("harness_queue_turns",)
    .dropColumn("priority",)
    .execute();

  await database.schema
    .alterTable("harness_queue_turns",)
    .dropColumn("requested_model",)
    .execute();
}
