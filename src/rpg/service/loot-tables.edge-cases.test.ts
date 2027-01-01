import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema.js";
import { createTestDb, } from "../../test-utils/create-test-db.js";
import { addLootEntry, createLootTable, rollLootTable, } from "./loot-tables.js";

let db: Kysely<DB>;

beforeAll(async () => {
  ({ db, } = await createTestDb());
},);

afterAll(async () => {
  await db.destroy();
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

describe("rollLootTable — quantity boundaries", () => {
  test("min === max entries always roll exactly min, whatever the draw", async () => {
    const tableId = await createLootTable({ database: db, }, { name: "Fixed", sourceType: "quest", },);
    await addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "Key",
      itemType: "trinket",
      rarity: "rare",
      weight: 1,
      minQuantity: 3,
      maxQuantity: 3,
    },);

    for (const draw of [0, 0.5, 0.999999,]) {
      const result = await withRandom(draw, () => rollLootTable({ database: db, }, tableId,),);
      expect(result?.quantity,).toBe(3,);
    }
  });

  test("quantity reaches max at the top of the draw range", async () => {
    const tableId = await createLootTable({ database: db, }, { name: "Ranged", sourceType: "shop", },);
    await addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "Arrows",
      itemType: "ammo",
      rarity: "common",
      weight: 1,
      minQuantity: 2,
      maxQuantity: 5,
    },);

    const result = await withRandom(0.999999, () => rollLootTable({ database: db, }, tableId,),);
    // 2 + floor(0.999999 * 4) = 5
    expect(result?.quantity,).toBe(5,);
  });

  // Degenerate config: totalWeight 0 → random 0 → the first entry wins.
  // Deterministic, so we pin it rather than require an exception.
  test("an all-zero-weight table deterministically rolls the first entry", async () => {
    const tableId = await createLootTable({ database: db, }, { name: "Zeroed", sourceType: "chest", },);
    await addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "Coin",
      itemType: "junk",
      rarity: "common",
      weight: 0,
    },);

    await addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "Sword",
      itemType: "weapon",
      rarity: "uncommon",
      weight: 0,
    },);

    const result = await withRandom(0.999999, () => rollLootTable({ database: db, }, tableId,),);
    expect(result?.itemName,).toBe("Coin",);
  });

  test("inverted bounds are rejected on write; legacy rows roll the configured minimum", async () => {
    const tableId = await createLootTable({ database: db, }, { name: "Inverted", sourceType: "chest", },);

    await expect(addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "Bugged Bundle",
      itemType: "junk",
      rarity: "common",
      weight: 1,
      minQuantity: 5,
      maxQuantity: 2,
    },),).rejects.toThrow();

    // Simulate a pre-guard row written straight to the table.
    await db.insertInto("loot_entries",).values({
      loot_table_id: tableId,
      item_name: "Legacy Bundle",
      description: null,
      item_type: "junk",
      weight: 1,
      min_quantity: 5,
      max_quantity: 2,
    },).execute();

    const result = await withRandom(0.999999, () => rollLootTable({ database: db, }, tableId,),);
    expect(result?.quantity,).toBe(5,);
  });

  test("negative entry weights are rejected", async () => {
    const tableId = await createLootTable({ database: db, }, { name: "Negative", sourceType: "chest", },);
    await expect(addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "Cursed Item",
      itemType: "junk",
      rarity: "common",
      weight: -5,
    },),).rejects.toThrow();
  });
});

describe("rollLootTable — min_level gating", () => {
  test("entries above the character's level are excluded; equal level is included", async () => {
    const tableId = await createLootTable({ database: db, }, { name: "Gated", sourceType: "quest", },);
    await addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "Low",
      itemType: "trinket",
      rarity: "common",
      weight: 1,
    },);

    await addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "High",
      itemType: "trinket",
      rarity: "legendary",
      weight: 1000,
      minLevel: 20,
    },);

    // Below min_level the heavy entry cannot win regardless of the draw.
    const below = await withRandom(0.999999, () => rollLootTable({ database: db, }, tableId, 1,),);
    expect(below?.itemName,).toBe("Low",);

    // At exactly min_level the gated entry is back in the pool.
    const atMin = await withRandom(0.999999, () => rollLootTable({ database: db, }, tableId, 20,),);
    expect(atMin?.itemName,).toBe("High",);
  });

  test("a level below every entry's min_level returns the empty (null) shape", async () => {
    const tableId = await createLootTable({ database: db, }, { name: "AllGated", sourceType: "quest", },);
    await addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "Endgame",
      itemType: "weapon",
      rarity: "artifact",
      weight: 1,
      minLevel: 20,
    },);

    const result = await rollLootTable({ database: db, }, tableId, 1,);
    expect(result,).toBeNull();
  });

  test("legacy negative or fractional min_level rows gate as 0", async () => {
    const tableId = await createLootTable({ database: db, }, { name: "Legacy", sourceType: "chest", },);
    await addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "Weird",
      itemType: "junk",
      rarity: "common",
      weight: 1,
      minLevel: -5,
    },);

    // A level-0 character still rolls the row (gate normalised to 0).
    const result = await withRandom(0, () => rollLootTable({ database: db, }, tableId, 0,),);
    expect(result?.itemName,).toBe("Weird",);
  });

  test("weight distribution is unchanged when nothing is filtered", async () => {
    const tableId = await createLootTable({ database: db, }, { name: "Ungated", sourceType: "chest", },);
    await addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "A",
      itemType: "junk",
      rarity: "common",
      weight: 1,
      minLevel: 0,
    },);

    await addLootEntry({ database: db, }, {
      lootTableId: tableId,
      itemName: "B",
      itemType: "junk",
      rarity: "common",
      weight: 1,
      minLevel: 0,
    },);

    for (const characterLevel of [undefined, 10,] as const) {
      const first = await withRandom(0, () => rollLootTable({ database: db, }, tableId, characterLevel,),);
      expect(first?.itemName,).toBe("A",);
      const last = await withRandom(0.999999, () => rollLootTable({ database: db, }, tableId, characterLevel,),);
      expect(last?.itemName,).toBe("B",);
    }
  });
});
