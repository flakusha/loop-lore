// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 062_quest_offered_giver_assignee — quest offer lifecycle on `quests`.
 *
 * Nullable actor bindings: `giver_actor_id` is the actor offering the
 * quest, `assignee_actor_id` the actor it is offered to. Both NULL on
 * pre-existing rows (back-compat: those quests stay `active`).
 * One ADD COLUMN per alterTable (SQLite limit; see migrations README).
 */
import type { Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("quests",)
    .addColumn("giver_actor_id", "text", (col,) => col.references("actors.id",).onDelete("set null",),)
    .execute();

  await database.schema
    .alterTable("quests",)
    .addColumn("assignee_actor_id", "text", (col,) => col.references("actors.id",).onDelete("set null",),)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("quests",).dropColumn("assignee_actor_id",).execute();
  await database.schema.alterTable("quests",).dropColumn("giver_actor_id",).execute();
}
