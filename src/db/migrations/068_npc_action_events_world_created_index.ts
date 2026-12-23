// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 068_npc_action_events_world_created_index — reorder the 064 index to
 * match the only two queries that read `npc_action_events`:
 *
 * - retention prune (`autonomy/dispatch/npc-action-events.ts`):
 *   `WHERE world_id = ? ORDER BY created_at DESC, tick_index DESC, id DESC LIMIT 500`
 * - events route (`routes/worlds/autonomy-routes.ts`):
 *   `WHERE world_id = ? ORDER BY created_at DESC, tick_index DESC, id DESC LIMIT ?`
 *
 * 064 created `(world_id, tick_index, created_at)`, which serves neither
 * ordering — both paid a sort of the world's retained rows. The replacement
 * `(world_id, created_at DESC, tick_index DESC, id DESC)` is in exact
 * index order for both (`world_id` equality pins the first column).
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS "idx_npc_action_events_world_tick"`.execute(database,);
  await sql`CREATE INDEX "idx_npc_action_events_world_created" on "npc_action_events" ("world_id", "created_at" DESC, "tick_index" DESC, "id" DESC)`
    .execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS "idx_npc_action_events_world_created"`.execute(database,);
  await sql`CREATE INDEX "idx_npc_action_events_world_tick" on "npc_action_events" ("world_id", "tick_index", "created_at")`
    .execute(database,);
}
