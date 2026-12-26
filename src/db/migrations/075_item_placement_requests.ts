// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 075_item_placement_requests — pending placement queue for assistant item
 * placement (place_item / give_item).
 *
 * In `review_queue` worlds (the 073 default) the assistant cannot create item
 * instances directly: the tool writes a request row here and the world owner
 * resolves it through the story-items review surface. Exactly one of
 * location_id / actor_id is set, matching the requested kind.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("item_placement_requests",)
    .addColumn("id", "text", (col,) => col.primaryKey(),)
    .addColumn("world_id", "text", (col,) => col.notNull().references("worlds.id",).onDelete("cascade",),)
    .addColumn("item_id", "text", (col,) => col.notNull().references("items.id",).onDelete("cascade",),)
    .addColumn(
      "kind",
      "text",
      (col,) => col.notNull().check(sql`kind IN ('location', 'actor')`,),
    )
    .addColumn("location_id", "text", (col,) => col.references("locations.id",).onDelete("cascade",),)
    .addColumn("actor_id", "text", (col,) => col.references("actors.id",).onDelete("cascade",),)
    .addColumn(
      "quantity",
      "integer",
      (col,) => col.notNull().defaultTo(1,).check(sql`quantity > 0`,),
    )
    .addColumn("hidden", "integer", (col,) => col.notNull().defaultTo(0,),)
    .addColumn("chat_id", "text", (col,) => col.notNull().references("chats.id",).onDelete("cascade",),)
    .addColumn(
      "requested_by_role",
      "text",
      (col,) => col.notNull().defaultTo("assistant",).check(sql`requested_by_role IN ('user', 'assistant')`,),
    )
    .addColumn(
      "status",
      "text",
      (col,) => col.notNull().defaultTo("pending",).check(sql`status IN ('pending', 'approved', 'rejected')`,),
    )
    .addColumn("created_at", "text", (col,) => col.defaultTo(sql`(datetime('now'))`,).notNull(),)
    .addColumn("resolved_at", "text",)
    .execute();

  await sql`CREATE INDEX "idx_item_placement_requests_world_status" on "item_placement_requests" ("world_id", "status")`
    .execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.dropTable("item_placement_requests",).execute();
}
