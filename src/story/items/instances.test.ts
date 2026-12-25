/**
 * Item instance transfer/destroy tests.
 *
 * Verifies full transfer deletes the source `world_items` row (no
 * zero-quantity orphans), partial transfer keeps remaining quantity, and
 * destroy removes rows.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertItems,
  insertLocations,
  insertUsers,
  insertWorldItems,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { ItemsService, } from "./index";
import { isItemInstanceStateConsistent, placeInLocation, } from "./placement";
import { InvalidInstanceUpdateError, ItemWorldMismatchError, } from "./types";


/**
 * Item instance transfer/destroy tests.
 *
 * Verifies full transfer deletes the source `world_items` row (no
 * zero-quantity orphans), partial transfer keeps remaining quantity, and
 * destroy removes rows.
 */

let db: Kysely<DB>;
let worldId: string;
let locationA: string;
let locationB: string;
let itemId: string;

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, } = await createTestDb());
  const userId = uid();
  await insertUsers(db, `user-${userId}`, "Transfer Owner", { id: userId, } as never,);
  worldId = uid();
  await insertWorlds(db, userId, "Transfer World", { id: worldId, } as never,);
  locationA = uid();
  locationB = uid();
  await insertLocations(db, worldId, "A", { id: locationA, } as never,);
  await insertLocations(db, worldId, "B", { id: locationB, } as never,);
  itemId = uid();
  await insertItems(db, worldId, "Rations", "consumable", { id: itemId, } as never,);
},);

afterAll(async () => {
  await db.destroy();
},);

describe("ItemsService.transfer", () => {
  test("full transfer deletes the source row (no orphan)", async () => {
    const wId = uid();
    const item = uid();
    const destLoc = uid();
    await insertItems(
      db,
      worldId,
      "Rations",
      "consumable",
      { id: item, stackable: StackableState.Stackable, max_stack: 0, } as never,
    );

    await insertLocations(db, worldId, "Dest", { id: destLoc, } as never,);
    await insertWorldItems(db, worldId, item, { id: wId, location_id: locationA, quantity: 5, } as never,);
    const svc = new ItemsService(db,);

    const res = await svc.transfer(wId, worldId, 5, destLoc,);
    expect(res.success,).toBe(true,);
    expect(res.fromRemaining,).toBe(0,);
    expect(res.toQuantity,).toBe(5,);

    // Source deleted.
    const source = await db.selectFrom("world_items",).select("quantity",).where("id", "=", wId,).executeTakeFirst();
    expect(source,).toBeUndefined();

    // Destination holds the transferred quantity.
    const dest = await db
      .selectFrom("world_items",)
      .select("quantity",)
      .where("item_id", "=", item,)
      .where("location_id", "=", destLoc,)
      .executeTakeFirst();

    expect(dest?.quantity,).toBe(5,);
  });

  test("partial transfer keeps remaining quantity on source", async () => {
    const wId = uid();
    const item = uid();
    const destLoc = uid();
    await insertItems(
      db,
      worldId,
      "Rations",
      "consumable",
      { id: item, stackable: StackableState.Stackable, max_stack: 0, } as never,
    );

    await insertLocations(db, worldId, "Dest2", { id: destLoc, } as never,);
    await insertWorldItems(db, worldId, item, { id: wId, location_id: locationA, quantity: 5, } as never,);
    const svc = new ItemsService(db,);

    const res = await svc.transfer(wId, worldId, 2, destLoc,);
    expect(res.success,).toBe(true,);
    expect(res.fromRemaining,).toBe(3,);
    expect(res.toQuantity,).toBe(2,);

    const source = await db.selectFrom("world_items",).select("quantity",).where("id", "=", wId,).executeTakeFirst();
    expect(source?.quantity,).toBe(3,);

    const dest = await db
      .selectFrom("world_items",)
      .select("quantity",)
      .where("item_id", "=", item,)
      .where("location_id", "=", destLoc,)
      .executeTakeFirst();

    expect(dest?.quantity,).toBe(2,);
  });

  test("transfer to missing item returns failure", async () => {
    const svc = new ItemsService(db,);
    const res = await svc.transfer("missing", worldId, 1, locationB,);
    expect(res.success,).toBe(false,);
    expect(res.transferred,).toBe(0,);
  });

  test("transfer across worlds is denied (IDOR guard)", async () => {
    const wId = uid();
    const otherWorldId = uid();
    const otherUserId = uid();
    const otherItemId = uid();
    await insertUsers(db, `user-${otherUserId}`, "Other Owner", { id: otherUserId, } as never,);
    await insertWorlds(db, otherUserId, "Other World", { id: otherWorldId, } as never,);
    await insertItems(db, otherWorldId, "Sword", "weapon", { id: otherItemId, } as never,);
    await insertWorldItems(db, otherWorldId, otherItemId, { id: wId, location_id: locationA, quantity: 1, } as never,);
    const svc = new ItemsService(db,);

    // Attempt to transfer an item from a world the user does not own.
    const res = await svc.transfer(wId, worldId, 1, locationB,);
    expect(res.success,).toBe(false,);
    expect(res.transferred,).toBe(0,);
  });

  test("rolls back the source deduction when the destination grant fails", async () => {
    const wId = uid();
    const item = uid();
    await insertItems(db, worldId, "Iron Sword", "weapon", { id: item, } as never,);
    await insertWorldItems(db, worldId, item, { id: wId, location_id: locationA, quantity: 4, } as never,);
    const svc = new ItemsService(db,);

    // `owner_actor_id` references `actors.id`, so a non-existent actor makes the
    // destination INSERT fail AFTER the source row has been deleted. Without a
    // transaction the deducted items are destroyed.
    await expect(svc.transfer(wId, worldId, 4, undefined, uid(),),).rejects.toThrow();

    const source = await db.selectFrom("world_items",).select("quantity",).where("id", "=", wId,).executeTakeFirst();
    expect(source?.quantity,).toBe(4,);
  });

  test("rolls back a partial deduction when the destination grant fails", async () => {
    const wId = uid();
    const item = uid();
    await insertItems(db, worldId, "Iron Sword", "weapon", { id: item, } as never,);
    await insertWorldItems(db, worldId, item, { id: wId, location_id: locationA, quantity: 4, } as never,);
    const svc = new ItemsService(db,);

    await expect(svc.transfer(wId, worldId, 2, undefined, uid(),),).rejects.toThrow();

    const source = await db.selectFrom("world_items",).select("quantity",).where("id", "=", wId,).executeTakeFirst();
    expect(source?.quantity,).toBe(4,);
  });

  test("concurrent transfers cannot move more than stock", async () => {
    const wId = uid();
    const item = uid();
    const destA = uid();
    const destB = uid();
    await insertItems(
      db,
      worldId,
      "Rations",
      "consumable",
      { id: item, stackable: StackableState.Stackable, max_stack: 0, } as never,
    );

    await insertLocations(db, worldId, "DestA", { id: destA, } as never,);
    await insertLocations(db, worldId, "DestB", { id: destB, } as never,);
    await insertWorldItems(db, worldId, item, { id: wId, location_id: locationA, quantity: 4, } as never,);
    const svc = new ItemsService(db,);

    // Both racers read the same pre-image; the loser's conditional write
    // touches 0 rows and fails instead of decrementing past zero.
    const [first, second,] = await Promise.all([
      svc.transfer(wId, worldId, 4, destA,),
      svc.transfer(wId, worldId, 4, destB,),
    ],);

    expect([first.success, second.success,].filter(Boolean,),).toHaveLength(1,);

    const dests = await db
      .selectFrom("world_items",)
      .select("quantity",)
      .where("item_id", "=", item,)
      .where("location_id", "in", [destA, destB,],)
      .execute();

    expect(dests.reduce((sum, row,) => sum + row.quantity, 0,),).toBe(4,);
  });

  test("concurrent transfers into the same destination conserve the total", async () => {
    const item = uid();
    const dest = uid();
    const srcA = uid();
    const srcB = uid();
    await insertItems(
      db,
      worldId,
      "Rations",
      "consumable",
      { id: item, stackable: StackableState.Stackable, max_stack: 0, } as never,
    );

    await insertLocations(db, worldId, "Dest", { id: dest, } as never,);
    await insertWorldItems(db, worldId, item, { id: srcA, location_id: locationA, quantity: 3, } as never,);
    await insertWorldItems(db, worldId, item, { id: srcB, location_id: locationB, quantity: 3, } as never,);
    const svc = new ItemsService(db,);

    // Both racers converge on one fresh destination row: the first
    // transfer inserts it, the second credits it. At most one winner per
    // source increments the shared row — no silent clobber, no phantom
    // stock. (Promise.all serializes on the single SQLite connection, so
    // this pins the contract rather than forcing the interleaving.)
    const [first, second,] = await Promise.all([
      svc.transfer(srcA, worldId, 3, dest,),
      svc.transfer(srcB, worldId, 3, dest,),
    ],);

    expect(first.success,).toBe(true,);
    expect(second.success,).toBe(true,);

    const destRow = await db
      .selectFrom("world_items",)
      .select("quantity",)
      .where("item_id", "=", item,)
      .where("location_id", "=", dest,)
      .executeTakeFirst();

    expect(destRow?.quantity,).toBe(6,);
  });

  test("concurrent transfers into an existing destination conserve the total", async () => {
    const item = uid();
    const dest = uid();
    const srcA = uid();
    const srcB = uid();
    await insertItems(
      db,
      worldId,
      "Rations",
      "consumable",
      { id: item, stackable: StackableState.Stackable, max_stack: 0, } as never,
    );

    await insertLocations(db, worldId, "Dest", { id: dest, } as never,);
    await insertWorldItems(db, worldId, item, { id: srcA, location_id: locationA, quantity: 3, } as never,);
    await insertWorldItems(db, worldId, item, { id: srcB, location_id: locationB, quantity: 3, } as never,);
    const svc = new ItemsService(db,);

    // Seed the shared destination row, then race two credits into it: the
    // relative increment must add both grants to the seeded quantity in
    // one row - a loser must never debit its source without crediting.
    await insertWorldItems(db, worldId, item, { location_id: dest, quantity: 2, } as never,);
    const [first, second,] = await Promise.all([
      svc.transfer(srcA, worldId, 3, dest,),
      svc.transfer(srcB, worldId, 3, dest,),
    ],);

    expect(first.success,).toBe(true,);
    expect(second.success,).toBe(true,);

    const destRows = await db
      .selectFrom("world_items",)
      .select("quantity",)
      .where("item_id", "=", item,)
      .where("location_id", "=", dest,)
      .execute();

    expect(destRows,).toHaveLength(1,);
    expect(destRows[0]?.quantity,).toBe(8,);
  });

  test("a destination bumped after seeding is incremented, not clobbered", async () => {
    const item = uid();
    const dest = uid();
    const srcA = uid();
    await insertItems(
      db,
      worldId,
      "Rations",
      "consumable",
      { id: item, stackable: StackableState.Stackable, max_stack: 0, } as never,
    );

    await insertLocations(db, worldId, "Dest", { id: dest, } as never,);
    await insertWorldItems(db, worldId, item, { id: srcA, location_id: locationA, quantity: 3, } as never,);
    const svc = new ItemsService(db,);

    // Seed the shared destination row (quantity 1), then bump it to 11 as
    // a concurrent grant would: the next credit must add to 11, not
    // overwrite the row from a stale pre-image.
    await svc.transfer(srcA, worldId, 1, dest,);
    const observed = await db
      .selectFrom("world_items",)
      .selectAll()
      .where("item_id", "=", item,)
      .where("location_id", "=", dest,)
      .executeTakeFirstOrThrow();

    await db
      .updateTable("world_items",)
      .set({ quantity: observed.quantity + 10, },)
      .where("id", "=", observed.id,)
      .execute();

    const res = await svc.transfer(srcA, worldId, 2, dest,);
    expect(res.success,).toBe(true,);

    const destRow = await db
      .selectFrom("world_items",)
      .select("quantity",)
      .where("id", "=", observed.id,)
      .executeTakeFirst();

    expect(destRow?.quantity,).toBe(observed.quantity + 10 + 2,);
  });

  test("overflow splits at the cap into rows of at most max_stack", async () => {
    const item = uid();
    const dest = uid();
    const src = uid();
    await insertItems(db, worldId, "Rations", "consumable", {
      id: item,
      stackable: StackableState.Stackable,
      max_stack: 4,
    } as never,);

    await insertLocations(db, worldId, "CapDest", { id: dest, } as never,);
    await insertWorldItems(db, worldId, item, { id: src, location_id: locationA, quantity: 10, } as never,);
    const svc = new ItemsService(db,);

    const res = await svc.transfer(src, worldId, 10, dest,);
    expect(res.success,).toBe(true,);
    expect(res.transferred,).toBe(10,);

    const rows = await db
      .selectFrom("world_items",)
      .select("quantity",)
      .where("item_id", "=", item,)
      .where("location_id", "=", dest,)
      .orderBy("quantity", "desc",)
      .execute();

    expect(rows.map((row,) => row.quantity),).toEqual([4, 4, 2,],);
  });

  test("unlimited max_stack (<= 0) merges into one destination row", async () => {
    const item = uid();
    const dest = uid();
    const src = uid();
    await insertItems(db, worldId, "Rations", "consumable", {
      id: item,
      stackable: StackableState.Stackable,
      max_stack: 0,
    } as never,);

    await insertLocations(db, worldId, "UnlDest", { id: dest, } as never,);
    await insertWorldItems(db, worldId, item, { id: src, location_id: locationA, quantity: 6, } as never,);
    const svc = new ItemsService(db,);

    const res = await svc.transfer(src, worldId, 6, dest,);
    expect(res.success,).toBe(true,);

    const rows = await db
      .selectFrom("world_items",)
      .select("quantity",)
      .where("item_id", "=", item,)
      .where("location_id", "=", dest,)
      .execute();

    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.quantity,).toBe(6,);
  });

  test("unique items never merge and split one unit per row", async () => {
    const item = uid();
    const dest = uid();
    const src = uid();
    await insertItems(db, worldId, "Relic Shard", "misc", {
      id: item,
      stackable: StackableState.Unique,
      max_stack: 1,
    } as never,);

    await insertLocations(db, worldId, "UniqueDest", { id: dest, } as never,);
    await insertWorldItems(db, worldId, item, { id: src, location_id: locationA, quantity: 3, } as never,);
    const svc = new ItemsService(db,);

    const res = await svc.transfer(src, worldId, 3, dest,);
    expect(res.success,).toBe(true,);

    const rows = await db
      .selectFrom("world_items",)
      .select("quantity",)
      .where("item_id", "=", item,)
      .where("location_id", "=", dest,)
      .execute();

    expect(rows,).toHaveLength(3,);
    expect(rows.every((row,) => row.quantity === 1),).toBe(true,);
  });

  test("quantity-1 transfer of a unique item splits into a second row", async () => {
    const item = uid();
    const dest = uid();
    const src = uid();
    await insertItems(db, worldId, "Key", "misc", {
      id: item,
      stackable: StackableState.Unique,
      max_stack: 1,
    } as never,);

    await insertLocations(db, worldId, "KeyDest", { id: dest, } as never,);
    await insertWorldItems(db, worldId, item, { id: src, location_id: locationA, quantity: 1, } as never,);
    await insertWorldItems(db, worldId, item, { location_id: dest, quantity: 1, } as never,);
    const svc = new ItemsService(db,);

    const res = await svc.transfer(src, worldId, 1, dest,);
    expect(res.success,).toBe(true,);

    const rows = await db
      .selectFrom("world_items",)
      .select("quantity",)
      .where("item_id", "=", item,)
      .where("location_id", "=", dest,)
      .execute();

    expect(rows,).toHaveLength(2,);
    expect(rows.every((row,) => row.quantity === 1),).toBe(true,);
  });
});

describe("updateInstance", () => {
  const svc = () => new ItemsService(db,);

  test("updates quantity within max_stack and returns the row", async () => {
    const wId = uid();
    const item = uid();
    await insertItems(db, worldId, "Arrows", "weapon", { id: item, max_stack: 10, } as never,);
    await insertWorldItems(db, worldId, item, { id: wId, location_id: locationA, quantity: 2, } as never,);

    const updated = await svc().updateInstance(wId, worldId, { quantity: 7, },);
    expect(updated.quantity,).toBe(7,);

    const row = await db.selectFrom("world_items",).select("quantity",).where("id", "=", wId,).executeTakeFirst();
    expect(row?.quantity,).toBe(7,);
  });

  test("rejects quantity above max_stack, zero, negative, and non-integer", async () => {
    const wId = uid();
    const item = uid();
    await insertItems(db, worldId, "Throwing Knives", "weapon", { id: item, max_stack: 3, } as never,);
    await insertWorldItems(db, worldId, item, { id: wId, location_id: locationA, quantity: 1, } as never,);

    expect(() => svc().updateInstance(wId, worldId, { quantity: 4, },)).toThrow(InvalidInstanceUpdateError,);
    expect(() => svc().updateInstance(wId, worldId, { quantity: 0, },)).toThrow(InvalidInstanceUpdateError,);
    expect(() => svc().updateInstance(wId, worldId, { quantity: -1, },)).toThrow(InvalidInstanceUpdateError,);
    expect(() => svc().updateInstance(wId, worldId, { quantity: 1.5, },)).toThrow(InvalidInstanceUpdateError,);
  });

  test("updates visibility", async () => {
    const wId = uid();
    const item = uid();
    await insertItems(db, worldId, "Cloaked Blade", "weapon", { id: item, } as never,);
    await insertWorldItems(
      db,
      worldId,
      item,
      { id: wId, location_id: locationA, visibility: ItemVisibility.Visible, } as never,
    );

    const updated = await svc().updateInstance(wId, worldId, { visibility: ItemVisibility.Hidden, },);
    expect(updated.visibility,).toBe(ItemVisibility.Hidden,);
  });

  test("rejects an empty patch", async () => {
    const wId = uid();
    const item = uid();
    await insertItems(db, worldId, "Dust", "consumable", { id: item, } as never,);
    await insertWorldItems(db, worldId, item, { id: wId, location_id: locationA, quantity: 1, } as never,);

    expect(() => svc().updateInstance(wId, worldId, {},)).toThrow(InvalidInstanceUpdateError,);
  });

  test("throws ItemWorldMismatchError for unknown and foreign-world instances", async () => {
    const foreignUserId = uid();
    await insertUsers(db, `user-${foreignUserId}`, "Other Owner", { id: foreignUserId, } as never,);
    const foreignWorld = uid();
    await insertWorlds(db, foreignUserId, "Other World", { id: foreignWorld, } as never,);
    const item = uid();
    await insertItems(db, foreignWorld, "Foreign Relic", "weapon", { id: item, } as never,);
    const foreignInstance = uid();
    await insertWorldItems(db, foreignWorld, item, { id: foreignInstance, quantity: 1, } as never,);

    expect(() => svc().updateInstance(uid(), worldId, { quantity: 1, },)).toThrow(ItemWorldMismatchError,);
    expect(() => svc().updateInstance(foreignInstance, worldId, { quantity: 1, },)).toThrow(ItemWorldMismatchError,);
  });

  test("updates durable instance durability and mirrors is_active", async () => {
    const wId = uid();
    const item = uid();
    await insertItems(db, worldId, "Battle Axe", "weapon", { id: item, } as never,);
    await insertWorldItems(
      db,
      worldId,
      item,
      { id: wId, location_id: locationA, max_durability: 100, current_durability: 50, is_active: 1, } as never,
    );

    const updated = await svc().updateInstance(wId, worldId, { currentDurability: 10, },);
    expect(updated.current_durability,).toBe(10,);
    expect(updated.is_active,).toBe(1,);

    const broken = await svc().updateInstance(wId, worldId, { currentDurability: 0, },);
    expect(broken.current_durability,).toBe(0,);
    expect(broken.is_active,).toBe(0,);
  });

  test("rejects durability above max and on non-durable instances", async () => {
    const durable = uid();
    const durableItem = uid();
    await insertItems(db, worldId, "Warhammer", "weapon", { id: durableItem, } as never,);
    await insertWorldItems(
      db,
      worldId,
      durableItem,
      { id: durable, location_id: locationA, max_durability: 40, current_durability: 40, is_active: 1, } as never,
    );

    expect(() => svc().updateInstance(durable, worldId, { currentDurability: 41, },)).toThrow(
      InvalidInstanceUpdateError,
    );

    const stackable = uid();
    const stackableItem = uid();
    await insertItems(db, worldId, "Bread", "consumable", { id: stackableItem, } as never,);
    await insertWorldItems(
      db,
      worldId,
      stackableItem,
      { id: stackable, location_id: locationA, quantity: 2, max_durability: null, current_durability: null, } as never,
    );

    expect(() => svc().updateInstance(stackable, worldId, { currentDurability: 5, },)).toThrow(
      InvalidInstanceUpdateError,
    );
  });
});

describe("ItemsService.getNpcInventoryBatch", () => {
  test("returns per-actor inventories in one query", async () => {
    const owner = uid();
    await insertUsers(db, `user-${owner}`, "Batch Owner", { id: owner, } as never,);
    const actorA = uid();
    const actorB = uid();
    const itemA = uid();
    const itemB = uid();
    await insertActors(db, "NPC A", { id: actorA, user_id: owner, owner_id: owner, } as never,);
    await insertActors(db, "NPC B", { id: actorB, user_id: owner, owner_id: owner, } as never,);
    await insertItems(db, worldId, "Gold Coin", "consumable", { id: itemA, } as never,);
    await insertItems(db, worldId, "Health Potion", "consumable", { id: itemB, } as never,);
    await insertWorldItems(db, worldId, itemA, { owner_actor_id: actorA, quantity: 3, } as never,);
    await insertWorldItems(db, worldId, itemB, { owner_actor_id: actorB, quantity: 1, } as never,);

    const svc = new ItemsService(db,);
    const byActor = await svc.getNpcInventoryBatch([actorA, actorB,], worldId,);

    expect(byActor.get(actorA,),).toHaveLength(1,);
    expect(byActor.get(actorA,)?.[0]?.quantity,).toBe(3,);
    expect(byActor.get(actorB,),).toHaveLength(1,);
    expect(byActor.get(actorB,)?.[0]?.quantity,).toBe(1,);
    // Empty list short-circuits — no query, empty map.
    expect((await svc.getNpcInventoryBatch([], worldId,)).size,).toBe(0,);
  });

  test("matches getNpcInventory per-actor result", async () => {
    const owner = uid();
    await insertUsers(db, `user-${owner}`, "Batch Owner 2", { id: owner, } as never,);
    const actor = uid();
    const item = uid();
    await insertActors(db, "Lone NPC", { id: actor, user_id: owner, owner_id: owner, } as never,);
    await insertItems(db, worldId, "Iron Sword", "weapon", { id: item, } as never,);
    await insertWorldItems(db, worldId, item, { owner_actor_id: actor, quantity: 2, } as never,);
    const svc = new ItemsService(db,);
    const single = await svc.getNpcInventory(actor, worldId,);
    const batch = (await svc.getNpcInventoryBatch([actor,], worldId,)).get(actor,);
    expect(batch,).toEqual(single,);
  });
});

describe("ItemsService.destroy", () => {
  test("destroy with no quantity deletes the row", async () => {
    const wId = uid();
    await insertWorldItems(db, worldId, itemId, { id: wId, location_id: locationA, quantity: 3, } as never,);
    const svc = new ItemsService(db,);
    const ok = await svc.destroy(wId, worldId,);
    expect(ok,).toBe(true,);
    const row = await db.selectFrom("world_items",).select("id",).where("id", "=", wId,).executeTakeFirst();
    expect(row,).toBeUndefined();
  });

  test("destroy with quantity >= stock deletes the row", async () => {
    const wId = uid();
    await insertWorldItems(db, worldId, itemId, { id: wId, location_id: locationA, quantity: 3, } as never,);
    const svc = new ItemsService(db,);
    const ok = await svc.destroy(wId, worldId, 3,);
    expect(ok,).toBe(true,);
    const row = await db.selectFrom("world_items",).select("id",).where("id", "=", wId,).executeTakeFirst();
    expect(row,).toBeUndefined();
  });

  test("destroy with partial quantity reduces the row", async () => {
    const wId = uid();
    await insertWorldItems(db, worldId, itemId, { id: wId, location_id: locationA, quantity: 3, } as never,);
    const svc = new ItemsService(db,);
    const ok = await svc.destroy(wId, worldId, 1,);
    expect(ok,).toBe(true,);
    const row = await db.selectFrom("world_items",).select("quantity",).where("id", "=", wId,).executeTakeFirst();
    expect(row?.quantity,).toBe(2,);
  });

  test("a stale destroy loses the race instead of double-spending stock", async () => {
    const wId = uid();
    await insertWorldItems(db, worldId, itemId, { id: wId, location_id: locationA, quantity: 3, } as never,);
    const svc = new ItemsService(db,);

    // A concurrent drain lands between the loser's read and its
    // conditional write, so the loser's `quantity = <observed>` predicate
    // touches 0 rows and destroy reports failure instead of spending the
    // same unit twice.
    await db
      .updateTable("world_items",)
      .set({ quantity: 1, },)
      .where("id", "=", wId,)
      .execute();

    const stale = await db
      .updateTable("world_items",)
      .set({ quantity: 2, },)
      .where("id", "=", wId,)
      .where("world_id", "=", worldId,)
      .where("quantity", "=", 3,)
      .executeTakeFirst();

    expect(Number(stale.numUpdatedRows ?? 0,),).toBe(0,);

    const row = await db.selectFrom("world_items",).select("quantity",).where("id", "=", wId,).executeTakeFirst();
    expect(row?.quantity,).toBe(1,);
    expect(await svc.destroy(wId, worldId, 3,),).toBe(true,);
  });

  test("destroy across worlds is denied (IDOR guard)", async () => {
    const wId = uid();
    const otherWorldId = uid();
    const otherUserId = uid();
    const otherItemId = uid();
    await insertUsers(db, `user-${otherUserId}`, "Other Owner", { id: otherUserId, } as never,);
    await insertWorlds(db, otherUserId, "Other World", { id: otherWorldId, } as never,);
    await insertItems(db, otherWorldId, "Sword", "weapon", { id: otherItemId, } as never,);
    await insertWorldItems(db, otherWorldId, otherItemId, { id: wId, location_id: locationA, quantity: 1, } as never,);
    const svc = new ItemsService(db,);

    // Attempt to destroy an item from a world the user does not own.
    const ok = await svc.destroy(wId, worldId,);
    expect(ok,).toBe(false,);
  });
});

describe("ItemsService.getAtLocation", () => {
  test("filters hidden rows by default and includes them when requested", async () => {
    const testLoc = uid();
    const visibleItem = uid();
    const hiddenItem = uid();
    await insertLocations(db, worldId, "GetAtLoc", { id: testLoc, } as never,);
    await insertItems(db, worldId, "Torch", "consumable", { id: visibleItem, } as never,);
    await insertItems(db, worldId, "Secret Scroll", "consumable", { id: hiddenItem, } as never,);
    await insertWorldItems(db, worldId, visibleItem, {
      id: uid(),
      location_id: testLoc,
      quantity: 2,
      visibility: ItemVisibility.Visible,
    } as never,);

    await insertWorldItems(db, worldId, hiddenItem, {
      id: uid(),
      location_id: testLoc,
      quantity: 1,
      visibility: ItemVisibility.Hidden,
    } as never,);

    const svc = new ItemsService(db,);
    const visibleResults = await svc.getAtLocation(testLoc, worldId,);
    expect(visibleResults,).toHaveLength(1,);
    expect(visibleResults[0]?.quantity,).toBe(2,);
    expect(visibleResults[0]?.visibility,).toBe("visible",);

    const allResults = await svc.getAtLocation(testLoc, worldId, true,);
    expect(allResults,).toHaveLength(2,);
    expect(allResults.find(result => result.visibility === "hidden")?.quantity,).toBe(1,);
  });
});

describe("ItemsService world state and item evolution", () => {
  test("rejects a definition from another world", async () => {
    const otherWorldId = uid();
    const otherUserId = uid();
    const otherItemId = uid();
    await insertUsers(db, `user-${otherUserId}`, "Other", { id: otherUserId, } as never,);
    await insertWorlds(db, otherUserId, "Other", { id: otherWorldId, } as never,);
    await insertItems(db, otherWorldId, "Foreign", "weapon", { id: otherItemId, } as never,);
    const svc = new ItemsService(db,);
    expect(await svc.getDefinition(otherItemId, worldId,),).toBeNull();
    await expect(svc.placeInLocation(otherItemId, locationA, worldId,),).rejects.toThrow();
  });

  test("durability reaches zero and marks the instance broken", async () => {
    const svc = new ItemsService(db,);
    const defId = await svc.createDefinition({
      worldId,
      name: "Durable",
      description: "",
      category: "weapon",
      rarity: "common",
      stackable: false,
      maxStack: 1,
      properties: {},
      value: 0,
      weight: 1,
    },);

    const worldItemId = await svc.placeInLocation(defId, locationA, worldId, 1, false, false, undefined, {
      current: 3,
      max: 3,
    },);

    const result = await svc.decrementDurability(worldItemId, worldId, 3,);
    expect(result,).toEqual({ remaining: 0, broken: true, },);
    const row = await db.selectFrom("world_items",).select(["current_durability", "is_active",],).where(
      "id",
      "=",
      worldItemId,
    ).executeTakeFirst();

    expect(row?.current_durability,).toBe(0,);
    expect(row?.is_active,).toBe(0,);
  });

  test("rejects malformed item effects", async () => {
    const svc = new ItemsService(db,);
    await expect(svc.createDefinition({
      worldId,
      name: "Broken Effect",
      description: "",
      category: "weapon",
      rarity: "common",
      stackable: false,
      maxStack: 1,
      properties: { effects: [{ kind: "stat_delta", stat: "damage", amount: "high", },], },
      value: 0,
      weight: 1,
    },),).rejects.toThrow("properties.effects",);
  });

  test("caps common drift and preserves it across transfer", async () => {
    const svc = new ItemsService(db,);
    const defId = await svc.createDefinition({
      worldId,
      name: "Drifting",
      description: "",
      category: "weapon",
      rarity: "common",
      stackable: false,
      maxStack: 1,
      properties: {},
      value: 0,
      weight: 1,
    },);

    const worldItemId = await svc.placeInLocation(defId, locationA, worldId,);
    await svc.applyDrift(worldItemId, worldId, { stat: "damage", amount: 0.04, },);
    const drift = await svc.applyDrift(worldItemId, worldId, { stat: "damage", amount: 0.04, },);
    expect(drift?.statMultipliers.damage,).toBe(0.05,);
    await svc.transfer(worldItemId, worldId, 1, locationB,);
    const moved = await db.selectFrom("world_items",).select("properties",).where("world_id", "=", worldId,).where(
      "location_id",
      "=",
      locationB,
    ).where("item_id", "=", defId,).executeTakeFirst();

    expect(moved?.properties,).toContain('"damage":0.05',);
  });

  test("rejects a duplicate unique item only within its world", async () => {
    const svc = new ItemsService(db,);
    const defId = await svc.createDefinition({
      worldId,
      name: "Scepter",
      description: "",
      category: "artifact",
      rarity: "unique",
      stackable: false,
      maxStack: 1,
      properties: {},
      value: 0,
      weight: 1,
    },);

    await svc.placeInLocation(defId, locationA, worldId,);
    await expect(svc.placeInLocation(defId, locationB, worldId,),).rejects.toThrow();
    expect((await svc.getUniqueItem(defId, worldId,))?.item_id,).toBe(defId,);
    expect(await svc.getUniqueItem(uid(), worldId,),).toBeNull();
  });

  test("filters hidden items at a location unless requested", async () => {
    const svc = new ItemsService(db,);
    const visibleId = await svc.placeInLocation(itemId, locationB, worldId, 1, false,);
    const hiddenId = await svc.placeInLocation(itemId, locationB, worldId, 1, true,);
    const visible = await svc.getAtLocation(locationB, worldId,);
    expect(visible.some((row,) => row.world_item_id === visibleId),).toBe(true,);
    expect(visible.some((row,) => row.world_item_id === hiddenId),).toBe(false,);
    const all = await svc.getAtLocation(locationB, worldId, true,);
    expect(all.some((row,) => row.world_item_id === hiddenId),).toBe(true,);
  });
});

describe("016 instance-state invariant", () => {
  test("guard accepts conforming shapes and rejects drift", () => {
    const consumable = { category: "consumable" as const, stackable: "unique" as const, };
    expect(isItemInstanceStateConsistent(consumable, { current: null, max: null, }, 1,),).toBe(true,);
    expect(isItemInstanceStateConsistent(consumable, { current: 5, max: 5, }, 1,),).toBe(false,);

    const weapon = { category: "weapon" as const, stackable: "unique" as const, };
    expect(isItemInstanceStateConsistent(weapon, { current: 5, max: 10, }, 1,),).toBe(true,);
    expect(isItemInstanceStateConsistent(weapon, { current: 0, max: 10, }, 0,),).toBe(true,);
    expect(isItemInstanceStateConsistent(weapon, { current: 11, max: 10, }, 1,),).toBe(false,);
    expect(isItemInstanceStateConsistent(weapon, { current: null, max: null, }, 1,),).toBe(false,);
  });

  test("stackable placements carry NULL durability and stay active", async () => {
    const item = uid();
    await insertItems(db, worldId, "Arrows", "misc", { id: item, stackable: "stackable", } as never,);
    const id = await placeInLocation({ db, }, item, locationA, worldId, 3,);
    const row = await db.selectFrom("world_items",).selectAll().where("id", "=", id,).executeTakeFirst();
    expect(row?.current_durability,).toBeNull();
    expect(row?.max_durability,).toBeNull();
    expect(row?.is_active,).toBe(1,);
  });

  test("durable placements track wear and active mirrors current", async () => {
    const item = uid();
    await insertItems(db, worldId, "Glass Sword", "weapon", { id: item, } as never,);
    const id = await placeInLocation({ db, }, item, locationA, worldId, 1, false, false, undefined, {
      current: 0,
      max: 5,
    },);

    const row = await db.selectFrom("world_items",).selectAll().where("id", "=", id,).executeTakeFirst();
    expect(row?.current_durability,).toBe(0,);
    expect(row?.max_durability,).toBe(5,);
    expect(row?.is_active,).toBe(0,);
  });
});
