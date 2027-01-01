// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for recipe create/get/list/delete. */
import { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { createLogger, } from "../../../logger";
import { createTestDb, resetTestDb, } from "../../../test-utils/create-test-db";
import {
  insertCraftingRecipeMaterials,
  insertCraftingRecipes,
  insertItems,
  insertUsers,
  insertWorlds,
} from "../../../test-utils/insert-helpers";
import { createRecipe, deleteRecipe, getRecipe, listRecipes, } from "./crud";

createLogger({ level: "error", },);

let db: Kysely<DB>;
let sqlite: Database;

beforeAll(async () => {
  const testDb = await createTestDb();
  db = testDb.db;
  sqlite = testDb.sqlite;
},);

afterAll(async () => {
  await db.destroy();
},);

beforeEach(async () => {
  resetTestDb(sqlite,);
  await insertUsers(db, "owner", "Owner", { id: "user-owner", },);
  await insertWorlds(db, "user-owner", "World", { id: "world-1", },);
  await insertItems(db, "world-1", "Iron Ingot", "material", { id: "item-1", },);
  await insertItems(db, "world-1", "Iron Sword", "weapon", { id: "item-2", },);
  await insertCraftingRecipes(db, "world-1", "Iron Sword", "smithing", "item-2", "2026-01-01", "2026-01-01", {
    id: "recipe-1",
    tier: 1,
  },);

  await insertCraftingRecipes(db, "world-1", "Iron Dagger", "smithing", "item-2", "2026-01-01", "2026-01-01", {
    id: "recipe-2",
    tier: 2,
  },);

  await insertCraftingRecipes(db, "world-1", "Healing Draught", "alchemy", "item-1", "2026-01-01", "2026-01-01", {
    id: "recipe-3",
    tier: 1,
  },);
},);

describe("createRecipe", () => {
  test("stores the recipe and its materials", async () => {
    const id = await createRecipe(db, {
      worldId: "world-1",
      name: "Iron Axe",
      discipline: "smithing",
      tier: 1,
      levelRequired: 1,
      outputItemId: "item-2",
      tags: ["sharp",],
      materials: [{ itemId: "item-1", quantity: 2, },],
    },);

    const recipe = await getRecipe(db, id, "world-1",);
    expect(recipe?.name,).toBe("Iron Axe",);
    expect(recipe?.outputQuantity,).toBe(1,);
    expect(recipe?.materials.map((m,) => [m.itemId, m.quantity,]),).toEqual([["item-1", 2,],],);
  });

  test("stores a recipe without materials", async () => {
    const id = await createRecipe(db, {
      worldId: "world-1",
      name: "Empty Recipe",
      discipline: "alchemy",
      tier: 1,
      levelRequired: 1,
      outputItemId: "item-1",
      materials: [],
    },);

    expect((await getRecipe(db, id, "world-1",))?.materials,).toEqual([],);
  });
});

describe("getRecipe", () => {
  test("returns null for an unknown id", async () => {
    expect(await getRecipe(db, "recipe-missing", "world-1",),).toBeNull();
  });

  test("returns materials in sort order", async () => {
    await insertCraftingRecipeMaterials(db, "recipe-1", "item-1", "2026-01-01", { sort_order: 2, },);
    await insertCraftingRecipeMaterials(db, "recipe-1", "item-2", "2026-01-01", { sort_order: 1, },);

    const recipe = await getRecipe(db, "recipe-1", "world-1",);
    expect(recipe?.materials.map((m,) => m.sortOrder),).toEqual([1, 2,],);
  });
});

describe("listRecipes", () => {
  test("lists a world's recipes ordered by tier, name, id", async () => {
    const all = await listRecipes(db, "world-1",);
    expect(all.map((r,) => r.id),).toEqual(["recipe-3", "recipe-1", "recipe-2",],);
    expect(await listRecipes(db, "world-other",),).toEqual([],);
  });

  test("filters by discipline and tier", async () => {
    const smithing = await listRecipes(db, "world-1", { discipline: "smithing", },);
    expect(smithing.map((r,) => r.id),).toEqual(["recipe-1", "recipe-2",],);

    const tierOne = await listRecipes(db, "world-1", { tier: 1, },);
    expect(tierOne.map((r,) => r.id),).toEqual(["recipe-3", "recipe-1",],);
  });

  test("honors limit and offset", async () => {
    const page = await listRecipes(db, "world-1", { limit: 1, offset: 1, },);
    expect(page.map((r,) => r.id),).toEqual(["recipe-1",],);
  });

  test("includes each recipe's materials", async () => {
    await insertCraftingRecipeMaterials(db, "recipe-2", "item-1", "2026-01-01", {},);

    const dagger = (await listRecipes(db, "world-1",)).find((r,) => r.id === "recipe-2");
    expect(dagger?.materials.map((m,) => m.itemId),).toEqual(["item-1",],);
  });
});

describe("deleteRecipe", () => {
  test("deletes an existing recipe and its materials", async () => {
    await insertCraftingRecipeMaterials(db, "recipe-1", "item-1", "2026-01-01", {},);

    expect(await deleteRecipe(db, "recipe-1", "world-1",),).toBe(true,);
    expect(await getRecipe(db, "recipe-1", "world-1",),).toBeNull();
    const materials = await db.selectFrom("crafting_recipe_materials",).selectAll().execute();
    expect(materials,).toEqual([],);
  });

  test("returns false for an unknown id", async () => {
    expect(await deleteRecipe(db, "recipe-missing", "world-1",),).toBe(false,);
  });
});
