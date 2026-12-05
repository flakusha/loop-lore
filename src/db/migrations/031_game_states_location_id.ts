// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 031_game_states_location_id — scope game_states rows by location.
 *
 * `game_states` only carried `chat_id`, so the latest-row lookup leaked a
 * snapshot taken in one location into prompts rendered for another
 * (BUG-game-state-stays-stale-after-location-change). The nullable
 * `location_id` records where a snapshot was taken; legacy rows keep NULL
 * and stay visible to chat-wide (unscoped) lookups only.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("game_states",)
    .addColumn("location_id", "text",)
    .execute();

  await sql`CREATE INDEX "idx_game_states_chat_location" on "game_states" ("chat_id", "location_id")`.execute(
    database,
  );
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS "idx_game_states_chat_location"`.execute(database,);
  await database.schema
    .alterTable("game_states",)
    .dropColumn("location_id",)
    .execute();
}
