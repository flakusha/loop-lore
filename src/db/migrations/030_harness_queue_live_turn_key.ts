// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 030_harness_queue_live_turn_key — refuse duplicate LIVE turns only.
 *
 * A re-enqueue with a terminal predecessor must remain legal (documented
 * retry semantics), so the unique index is PARTIAL: only queued/running rows
 * with a non-null turn_key collide. No column changes — TS table types stay
 * as they are.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await sql`CREATE UNIQUE INDEX "idx_harness_queue_turns_live_turn_key"
    ON "harness_queue_turns" ("profile", "turn_key")
    WHERE "turn_key" IS NOT NULL AND "status" IN ('queued', 'running')`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS "idx_harness_queue_turns_live_turn_key"`.execute(database,);
}
