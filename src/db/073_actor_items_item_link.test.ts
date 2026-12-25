// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 073_actor_items_item_link — final-schema oracle + down/up round-trip +
 * backfill policy (unique exact name match in an actor's world; ambiguous
 * and unmatched rows stay NULL).
 */
import { describe, expect, test, } from "bun:test";
import { type Kysely, sql, } from "kysely";

import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActorItems,
  insertActors,
  insertChatParticipants,
  insertChats,
  insertItems,
  insertUsers,
  insertWorlds,
} from "../test-utils/insert-helpers";

/** The migration under test, with its `Kysely<unknown>` signature. */
interface Migration {
  up: (db: Kysely<unknown>,) => Promise<void>;
  down: (db: Kysely<unknown>,) => Promise<void>;
}

async function loadMigration(): Promise<Migration> {
  return await import("./migrations/073_actor_items_item_link");
}

describe("073_actor_items_item_link", () => {
  test("item_id column, FK to items, ON DELETE SET NULL and index exist", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const fks = sqlite.query("PRAGMA foreign_key_list(actor_items)",).all() as PragmaFk[];
      const link = fks.find((fk,) => fk.from === "item_id");
      expect(link,).toBeDefined();
      expect(link!.table,).toBe("items",);
      expect(link!.on_delete,).toBe("SET NULL",);

      const indexes = sqlite.query(
        "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='actor_items'",
      ).all() as { name: string }[];

      expect(indexes.map((i,) => i.name),).toContain("idx_actor_items_item_id",);

      const worldsCols = (await sql<{ name: string }>`SELECT name FROM pragma_table_info('worlds')`.execute(db,)).rows;
      expect(worldsCols.map((c,) => c.name),).toContain("item_generation_approval",);
    } finally {
      await db.destroy();
      sqlite.close();
    }
  });

  test("backfill links the unique in-world match, leaves ambiguous and unmatched rows NULL", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = await insertUsers(db, `link-${crypto.randomUUID()}`, "Linker",);
      await insertWorlds(db, userId, "World A", { id: "world-a", },);
      await insertWorlds(db, userId, "World B", { id: "world-b", },);
      const actorId = await insertActors(db, "Linker Actor", { user_id: userId, },);
      const chatId = await insertChats(db, "Link Chat", userId, { id: "chat-1", world_id: "world-a", },);
      await insertChatParticipants(db, chatId, actorId,);

      // unique match in the actor's world; same name in an unrelated world stays unlinked
      const uniqueItem = await insertItems(db, "world-a", "Iron Sword", "weapon",);
      await insertItems(db, "world-b", "Iron Sword", "weapon",);
      // ambiguous: two definitions with the same name in the actor's world
      await insertItems(db, "world-a", "Mushroom", "consumable",);
      await insertItems(db, "world-a", "Mushroom", "misc",);

      for (const name of ["Iron Sword", "Mushroom", "Ghost Cape",]) {
        await insertActorItems(db, actorId, name, "misc",);
      }

      const migration = await loadMigration();
      await migration.down(db as unknown as Kysely<unknown>,);
      const itemCols = (await sql<{ name: string }>`SELECT name FROM pragma_table_info('actor_items')`.execute(db,))
        .rows
        .map((c,) => c.name);

      expect(itemCols,).not.toContain("item_id",);
      await migration.up(db as unknown as Kysely<unknown>,);

      const linked = await db
        .selectFrom("actor_items",)
        .select(["name", "item_id",],)
        .execute();

      const byName = new Map(linked.map((r,) => [r.name, r.item_id,]),);
      expect(byName.get("Iron Sword",),).toBe(uniqueItem,);
      expect(byName.get("Mushroom",),).toBeNull();
      expect(byName.get("Ghost Cape",),).toBeNull();

      // no leftover rebuild table
      const tables = sqlite.query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'actor_items%'",
      ).all() as { name: string }[];

      expect(tables.map((t,) => t.name).sort(),).toEqual(["actor_items",],);
    } finally {
      await db.destroy();
      sqlite.close();
    }
  });

  test("an actor without chat participation is never linked", async () => {
    const { db, } = await createTestDb();
    try {
      const userId = await insertUsers(db, `lone-${crypto.randomUUID()}`, "Lone",);
      await insertWorlds(db, userId, "Lonely World", { id: "lonely-world", },);
      const actorId = await insertActors(db, "Lone Actor", { user_id: userId, },);
      await insertItems(db, "lonely-world", "Orphan Blade", "weapon",);
      await insertActorItems(db, actorId, "Orphan Blade", "weapon",);

      const migration = await loadMigration();
      await migration.down(db as unknown as Kysely<unknown>,);
      await migration.up(db as unknown as Kysely<unknown>,);

      const row = await db.selectFrom("actor_items",).select("item_id",).executeTakeFirstOrThrow();
      expect(row.item_id,).toBeNull();
    } finally {
      await db.destroy();
    }
  });
});

interface PragmaFk {
  from: string;
  table: string;
  on_delete: string;
}
