// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 076_harness_queue_turn_next_attempt_at — carry the next-eligible claim time
 * for a rate-limit-deferred harness turn. Nullable: rows without a deferral are
 * claimable immediately, preserving existing FIFO/priority behavior. The claim
 * query skips queued rows whose next_attempt_at is in the future so bounded
 * adaptive retry is DB-authoritative (no in-process sleep/busy loop).
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("harness_queue_turns",)
    .addColumn("next_attempt_at", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("harness_queue_turns",)
    .dropColumn("next_attempt_at",)
    .execute();
}
