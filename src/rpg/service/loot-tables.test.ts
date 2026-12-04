// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Loot-table quantity bounds added by the write guard and roll clamp.
 *
 * `addLootEntry` is the write boundary for user-supplied loot entries
 * (POST /api/rpg/loot/tables/:id/entries), so fractional and negative bounds
 * are rejected there. The roll stays defensive as well: legacy rows with a
 * negative minimum must never yield a negative quantity.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema.js";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db.js";
import { addLootEntry, createLootTable, rollLootTable, } from "./loot-tables.js";

let fixture: TestDb;
let db: Kysely<DB>;

beforeAll(async () => {
  fixture = await createTestDb();
  db = fixture.db;
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
},);

/**
 * Run the callback with Math.random pinned to a fixed draw.
 * @param draw - value Math.random() returns
 * @param fn - async work under the stub
 */
async function withRandom<T,>(draw: number, fn: () => Promise<T>,): Promise<T> {
  const original = Math.random;
  Math.random = () => draw;
  try {
    return await fn();
  } finally {
    Math.random = original;
  }
}

describe("loot entry quantity bounds", () => {
  test("addLootEntry rejects negative and fractional quantity bounds", async () => {
    const tableId = await createLootTable({ database: db, }, { name: "Bad", sourceType: "chest", },);

    await expect(addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "Negative",
      itemType: "junk",
      rarity: "common",
      weight: 1,
      minQuantity: -1,
      maxQuantity: 3,
    },),).rejects.toThrow(/minQuantity/,);

    await expect(addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "Negative",
      itemType: "junk",
      rarity: "common",
      weight: 1,
      minQuantity: 1,
      maxQuantity: -3,
    },),).rejects.toThrow(/maxQuantity/,);

    await expect(addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "Fractional",
      itemType: "junk",
      rarity: "common",
      weight: 1,
      minQuantity: 1.5,
      maxQuantity: 3,
    },),).rejects.toThrow(/minQuantity/,);
  });

  test("a legacy row with a negative minimum rolls a non-negative quantity", async () => {
    const tableId = await createLootTable({ database: db, }, { name: "Negative", sourceType: "chest", },);

    await db.insertInto("loot_entries",).values({
      loot_table_id: tableId,
      item_name: "Cursed Bundle",
      description: null,
      item_type: "junk",
      weight: 1,
      min_quantity: -4,
      max_quantity: 2,
    },).execute();

    for (const draw of [0, 0.5, 0.999999,]) {
      const result = await withRandom(draw, () => rollLootTable({ database: db, }, tableId,),);
      expect(result?.quantity,).toBeGreaterThanOrEqual(0,);
    }
  });
});
