// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 074_items_approved_at — review state for item definitions.
 *
 * `approved_at` is NULL for pending (assistant-generated, not yet live)
 * definitions and set for live ones. The backfill marks every pre-existing
 * row live: definitions authored before 074 were created by world owners,
 * seeding, loot minting, crafting or the procedural generator — all trusted
 * non-LLM paths — so none may silently leave the world economy. Only the
 * `create_item` assistant tool writes NULL from now on (review_queue mode).
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("items",)
    .addColumn("approved_at", "text",)
    .execute();

  await sql`UPDATE items SET approved_at = datetime('now') WHERE approved_at IS NULL`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("items",)
    .dropColumn("approved_at",)
    .execute();
}
