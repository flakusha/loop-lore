// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 038_harness_queue_turn_effort — carry a requested reasoning-effort level on
 * a queued harness turn. Persisted on the row so the dispatch runs exactly
 * what the enqueuer asked for after the claim; existing rows keep no level
 * (the harness's own default).
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("harness_queue_turns",)
    .addColumn("effort", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("harness_queue_turns",)
    .dropColumn("effort",)
    .execute();
}
