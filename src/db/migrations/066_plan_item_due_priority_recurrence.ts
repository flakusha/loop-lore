// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 066_plan_item_due_priority_recurrence — scheduling fields on `plan_items`.
 *
 * - `due_at`: ISO instant the card is due; NULL means unscheduled (workflow
 *   bridge pseudo-chat rows stay NULL).
 * - `priority`: 0 (default) is unprioritised; higher sorts first.
 * - `recurrence_unit` + `recurrence_interval`: interval recurrence. Both NULL
 *   for a one-shot card; when a recurring card is advanced to `done` the
 *   service spawns exactly one next `todo` occurrence.
 * - `quest_id`: optional link to the in-fiction quest system; a deleted quest
 *   clears the link instead of deleting the card.
 *
 * One ADD COLUMN per alterTable (SQLite limit; see migrations README).
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("plan_items",)
    .addColumn("due_at", "text",)
    .execute();

  await database.schema
    .alterTable("plan_items",)
    .addColumn("priority", "integer", (col,) => col.notNull().defaultTo(0,),)
    .execute();

  await database.schema
    .alterTable("plan_items",)
    .addColumn("recurrence_unit", "text", (col,) => col.check(sql`recurrence_unit IN ('day', 'week', 'month')`,),)
    .execute();

  await database.schema
    .alterTable("plan_items",)
    .addColumn(
      "recurrence_interval",
      "integer",
      (col,) => col.check(sql`recurrence_interval IS NULL OR recurrence_interval > 0`,),
    )
    .execute();

  await database.schema
    .alterTable("plan_items",)
    .addColumn("quest_id", "text", (col,) => col.references("quests.id",).onDelete("set null",),)
    .execute();

  await sql`CREATE INDEX IF NOT EXISTS idx_plan_items_owner_due
    ON plan_items (owner_id, due_at)`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS idx_plan_items_owner_due`.execute(database,);
  await database.schema.alterTable("plan_items",).dropColumn("quest_id",).execute();
  await database.schema.alterTable("plan_items",).dropColumn("recurrence_interval",).execute();
  await database.schema.alterTable("plan_items",).dropColumn("recurrence_unit",).execute();
  await database.schema.alterTable("plan_items",).dropColumn("priority",).execute();
  await database.schema.alterTable("plan_items",).dropColumn("due_at",).execute();
}
