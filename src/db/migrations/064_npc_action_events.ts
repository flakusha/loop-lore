// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 064_npc_action_events - auditable record of NPC actions produced by
 * autonomy dispatch targets (travel/migration, discovery/trade, BDI
 * reflection, GM beats).
 *
 * One row per dispatched action: the world and tick that produced it,
 * the kind (see `NpcActionKind` in src/db/enums-agency.ts), an optional
 * actor/subject reference (actor id, or the party id for party travel),
 * and a short human-readable summary. Append-only; retention keeps the
 * newest 500 rows per world, pruned by the recorder on insert.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("npc_action_events",)
    .addColumn("id", "text", (col,) => col.primaryKey(),)
    .addColumn(
      "world_id",
      "text",
      (col,) => col.notNull().references("worlds.id",).onDelete("cascade",),
    )
    .addColumn("chat_id", "text",)
    .addColumn("tick_index", "integer", (col,) => col.notNull(),)
    .addColumn("kind", "text", (col,) => col.notNull(),)
    .addColumn("actor_ref", "text",)
    .addColumn("subject_ref", "text",)
    .addColumn("summary", "text", (col,) => col.notNull(),)
    .addColumn("created_at", "integer", (col,) => col.notNull(),)
    .execute();

  await sql`CREATE INDEX "idx_npc_action_events_world_tick" on "npc_action_events" ("world_id", "tick_index", "created_at")`
    .execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS idx_npc_action_events_world_tick`.execute(database,);
  await database.schema.dropTable("npc_action_events",).execute();
}
