// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 069_actor_items_item_link — link actor inventory rows to item definitions.
 *
 * Two changes:
 *
 * 1. `actor_items.item_id` — nullable FK to `items(id)` (ON DELETE SET NULL,
 *    matching the baseline FK convention). This is the bridge between the
 *    flat actor inventory and the world-scoped item definitions: equip/use
 *    keep operating on `actor_items`, but every row can now name the
 *    definition it instantiates. The backfill links a row only when its name
 *    matches an `items` row in a world the owning actor participates in
 *    (via chats -> chat_participants) EXACTLY and UNIQUELY; ambiguous or
 *    unmatched rows stay NULL and are never guessed.
 *
 * 2. `worlds.item_generation_approval` — per-world approval mode for
 *    LLM-generated items: `review_queue` (default) or `auto_approve`.
 *    Enforced by the `create_item` assistant tool.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("actor_items",)
    .addColumn("item_id", "text", (col,) => col.references("items.id",).onDelete("set null",),)
    .execute();

  await sql`CREATE INDEX "idx_actor_items_item_id" on "actor_items" ("item_id")`.execute(database,);

  // Backfill: unique exact name match within a world the actor participates in.
  await sql`
    UPDATE actor_items SET item_id = (
      SELECT i.id FROM items i
      WHERE i.name = actor_items.name
        AND EXISTS (
          SELECT 1 FROM chat_participants p
          JOIN chats c ON c.id = p.chat_id
          WHERE p.actor_id = actor_items.actor_id AND c.world_id = i.world_id)
        AND NOT EXISTS (
          SELECT 1 FROM items i2
          WHERE i2.name = actor_items.name AND i2.id != i.id
            AND EXISTS (
              SELECT 1 FROM chat_participants p2
              JOIN chats c2 ON c2.id = p2.chat_id
              WHERE p2.actor_id = actor_items.actor_id AND c2.world_id = i2.world_id))
    )
  `.execute(database,);

  await database.schema
    .alterTable("worlds",)
    .addColumn(
      "item_generation_approval",
      "text",
      (col,) => col.notNull().defaultTo("review_queue",),
    )
    .execute();
}

/**
 * Reverse the migration. SQLite refuses `ALTER TABLE ... DROP COLUMN` on a
 * column that carries an inline FK clause, so `actor_items` is rebuilt from
 * the pre-073 DDL and the surviving rows copied back; the original indexes
 * are recreated because the rebuild drops them with the table.
 * @param database - Kysely instance
 */
export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("worlds",)
    .dropColumn("item_generation_approval",)
    .execute();

  await sql`DROP INDEX IF EXISTS "idx_actor_items_item_id"`.execute(database,);
  await sql`
    CREATE TABLE "actor_items_rebuild" (
      "id" text PRIMARY KEY NOT NULL,
      "actor_id" text NOT NULL REFERENCES "actors" ("id"),
      "name" text NOT NULL,
      "description" text,
      "item_type" text NOT NULL,
      "quantity" integer DEFAULT (1) NOT NULL,
      "value" integer DEFAULT (0) NOT NULL,
      "weight" real,
      "tags" text DEFAULT ('[]') NOT NULL,
      "metadata" text DEFAULT ('{}') NOT NULL,
      "equipped" text DEFAULT ('unequipped') NOT NULL,
      "sort_order" integer DEFAULT (0) NOT NULL,
      "created_at" text DEFAULT (datetime('now')) NOT NULL,
      "updated_at" text DEFAULT (datetime('now')) NOT NULL,
      "durability" integer DEFAULT (100) NOT NULL,
      "max_durability" integer DEFAULT (100) NOT NULL,
      CONSTRAINT "ck_actor_items_type" CHECK (item_type IN ('weapon','armor','consumable','key_item','quest_item','material','tool','container','treasure','book','artifact','misc','other'))
    )
  `.execute(database,);

  await sql`
    INSERT INTO "actor_items_rebuild" (
      "id", "actor_id", "name", "description", "item_type", "quantity", "value",
      "weight", "tags", "metadata", "equipped", "sort_order", "created_at",
      "updated_at", "durability", "max_durability"
    )
    SELECT
      "id", "actor_id", "name", "description", "item_type", "quantity", "value",
      "weight", "tags", "metadata", "equipped", "sort_order", "created_at",
      "updated_at", "durability", "max_durability"
    FROM "actor_items"
  `.execute(database,);

  await sql`DROP TABLE "actor_items"`.execute(database,);
  await sql`ALTER TABLE "actor_items_rebuild" RENAME TO "actor_items"`.execute(database,);
  await sql`CREATE INDEX "idx_actor_items_actor" on "actor_items" ("actor_id")`.execute(database,);
  await sql`CREATE INDEX "idx_actor_items_created_at" on "actor_items" ("created_at")`.execute(database,);
  await sql`CREATE INDEX "idx_actor_items_updated_at" on "actor_items" ("updated_at")`.execute(database,);
}
