// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 042_branch_scoped_snapshots — per-branch snapshot keys.
 *
 * `game_states.branch_id` keeps replay/swipe branches from sharing RPG
 * tracker state. `actor_memories` carries the matching branch key plus a
 * world_version so branched sessions restore only memories formed on their
 * branch at or before the viewer's world version. Existing rows keep NULL
 * branch keys (visible from every branch) and version 0 (visible at every
 * version), preserving today's unbranched behavior.
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("game_states",)
    .addColumn("branch_id", "text",)
    .execute();

  await database.schema
    .alterTable("actor_memories",)
    .addColumn("world_version", "integer", (column,) => column.notNull().defaultTo(0,),)
    .execute();

  await database.schema
    .alterTable("actor_memories",)
    .addColumn("branch_id", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("actor_memories",)
    .dropColumn("branch_id",)
    .execute();

  await database.schema
    .alterTable("actor_memories",)
    .dropColumn("world_version",)
    .execute();

  await database.schema
    .alterTable("game_states",)
    .dropColumn("branch_id",)
    .execute();
}
