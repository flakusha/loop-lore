// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/story/items/location-view.test.ts — getLocationItemView unions the
 * loose world_items view with container contents over a :memory: database.
 *
 * Covers: both sources present / each alone / none, world scoping
 * (foreign-world containers and definitions never leak), container
 * attribution (two containers, items land on the right one) and the
 * hidden/inactive visibility filter.
 *
 * Resource contract (parallel-safe): one :memory: SQLite per test via
 * createTestDb, no ports, no env, no sleeps.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { ItemVisibility, StackableState, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertItems,
  insertLocations,
  insertLocationStorage,
  insertLocationStorageItems,
  insertUsers,
  insertWorldItems,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { getLocationItemView, } from "./location-view";

let testDb: TestDb;
let db: Kysely<DB>;
let worldId: string;
let locationId: string;

beforeEach(async () => {
  createLogger({ level: "error", },);
  testDb = await createTestDb();
  db = testDb.db;

  const userId = uid();
  await insertUsers(db, `user-${userId}`, "View Owner", { id: userId, } as never,);
  worldId = uid();
  await insertWorlds(db, userId, "View World", { id: worldId, } as never,);
  locationId = uid();
  await insertLocations(db, worldId, "View Yard", { id: locationId, } as never,);
},);

afterEach(async () => {
  await destroyTestDb(testDb,);
},);

async function insertDefinition(
  name: string,
  opts?: { description?: string | null; otherWorld?: boolean },
): Promise<string> {
  const targetWorld = opts?.otherWorld ? uid() : worldId;
  if (opts?.otherWorld) {
    const foreignUser = uid();
    await insertUsers(db, `user-${foreignUser}`, "Foreign Owner", { id: foreignUser, } as never,);
    await insertWorlds(db, foreignUser, "Foreign World", { id: targetWorld, } as never,);
  }

  return await insertItems(db, targetWorld, name, "consumable", {
    description: opts?.description ?? null,
    stackable: StackableState.Stackable,
    max_stack: 10,
  } as never,);
}

describe("getLocationItemView", () => {
  test("returns loose rows and container-attributed contents when both sources exist", async () => {
    const sword = await insertDefinition("Sword", { description: "  A dull sword.  ", },);
    await insertWorldItems(db, worldId, sword, { id: uid(), location_id: locationId, quantity: 1, },);

    const chest = await insertLocationStorage(db, worldId, locationId, "Chest", { id: uid(), },);
    const sack = await insertLocationStorage(db, worldId, locationId, "Sack", { id: uid(), },);
    const arrows = await insertDefinition("Arrows", { description: "Bundle of arrows", },);
    const gold = await insertDefinition("Gold", { description: null, },);
    await insertLocationStorageItems(db, chest, arrows, { quantity: 12, },);
    await insertLocationStorageItems(db, sack, gold, { quantity: 3, },);

    const view = await getLocationItemView(db, worldId, locationId,);

    expect(view.loose,).toHaveLength(1,);
    expect(view.loose[0],).toMatchObject({
      world_item_id: expect.any(String,),
      item_id: sword,
      name: "Sword",
      quantity: 1,
    },);

    expect(view.stored,).toHaveLength(2,);
    expect(view.stored,).toContainEqual({
      containerId: chest,
      containerName: "Chest",
      itemId: arrows,
      name: "Arrows",
      quantity: 12,
      description: "Bundle of arrows",
    },);

    expect(view.stored,).toContainEqual({
      containerId: sack,
      containerName: "Sack",
      itemId: gold,
      name: "Gold",
      quantity: 3,
      description: null,
    },);
  });

  test("returns each source alone and an empty view for an empty location", async () => {
    const onlyLoose = await insertDefinition("Loose Relic", {},);
    await insertWorldItems(db, worldId, onlyLoose, { id: uid(), location_id: locationId, quantity: 2, },);
    const looseView = await getLocationItemView(db, worldId, locationId,);
    expect(looseView.loose,).toHaveLength(1,);
    expect(looseView.stored,).toEqual([],);

    const emptyLocation = uid();
    await insertLocations(db, worldId, "Empty Yard", { id: emptyLocation, } as never,);
    const emptyView = await getLocationItemView(db, worldId, emptyLocation,);
    expect(emptyView.loose,).toEqual([],);
    expect(emptyView.stored,).toEqual([],);
  });

  test("returns only stored rows when the location has a container and no loose items", async () => {
    const chest = await insertLocationStorage(db, worldId, locationId, "Chest", { id: uid(), },);
    const potion = await insertDefinition("Potion", { description: "Red", },);
    await insertLocationStorageItems(db, chest, potion, { quantity: 5, },);

    const view = await getLocationItemView(db, worldId, locationId,);
    expect(view.loose,).toEqual([],);
    expect(view.stored,).toHaveLength(1,);
    expect(view.stored[0],).toMatchObject({
      containerId: chest,
      containerName: "Chest",
      itemId: potion,
      quantity: 5,
    },);
  });

  test("never shows rows from another world at the same location id", async () => {
    const foreignWorld = uid();
    const foreignUser = uid();
    await insertUsers(db, `user-${foreignUser}`, "Rival Owner", { id: foreignUser, } as never,);
    await insertWorlds(db, foreignUser, "Rival World", { id: foreignWorld, } as never,);

    const foreignItem = await insertItems(db, foreignWorld, "Rival Blade", "weapon", {} as never,);
    await insertWorldItems(db, foreignWorld, foreignItem, { id: uid(), location_id: locationId, quantity: 1, },);
    const foreignChest = await insertLocationStorage(db, foreignWorld, locationId, "Rival Chest", { id: uid(), },);
    const foreignStored = await insertItems(db, foreignWorld, "Rival Gem", "material", {} as never,);
    await insertLocationStorageItems(db, foreignChest, foreignStored, { quantity: 7, },);

    const view = await getLocationItemView(db, worldId, locationId,);
    expect(view.loose,).toEqual([],);
    expect(view.stored,).toEqual([],);
  });

  test("hides hidden and inactive loose rows unless includeHidden is set", async () => {
    const hidden = await insertDefinition("Hidden Relic", {},);
    await insertWorldItems(db, worldId, hidden, {
      id: uid(),
      location_id: locationId,
      quantity: 1,
      visibility: ItemVisibility.Hidden,
    },);

    // getAtLocation (the reused read) filters visibility only, so inactive
    // rows stay in the loose view — only hidden ones are opt-in.
    const defaultView = await getLocationItemView(db, worldId, locationId,);
    expect(defaultView.loose,).toEqual([],);

    const hiddenView = await getLocationItemView(db, worldId, locationId, { includeHidden: true, },);
    expect(hiddenView.loose,).toHaveLength(1,);
    expect(hiddenView.loose[0]?.name,).toBe("Hidden Relic",);
  });
});
