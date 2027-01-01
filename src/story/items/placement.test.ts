/**
 * placeInLocation stacking + stackHeadroom tests.
 *
 * SPDX-License-Identifier: LGPL-3.0-or-later
 * SPDX-FileCopyrightText: 2026 Loop Lore Contributors
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { StackableState, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertItems, insertLocations, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { ItemsService, } from "./index";
import { stackHeadroom, } from "./placement";

let db: Kysely<DB>;
let worldId: string;
let locationId: string;

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, } = await createTestDb());
  const userId = uid();
  await insertUsers(db, `user-${userId}`, "Placement Owner", { id: userId, } as never,);
  worldId = uid();
  await insertWorlds(db, userId, "Placement World", { id: worldId, } as never,);
  locationId = uid();
  await insertLocations(db, worldId, "Stack Yard", { id: locationId, } as never,);
},);

afterAll(async () => {
  await db.destroy();
},);

describe("stackHeadroom", () => {
  test("unique definitions never stack", () => {
    expect(stackHeadroom(0, 10, StackableState.Unique,),).toBe(0,);
  });

  test("null, absent or non-positive max_stack is unlimited", () => {
    expect(stackHeadroom(50, null,),).toBe(Number.POSITIVE_INFINITY,);
    expect(stackHeadroom(50, undefined,),).toBe(Number.POSITIVE_INFINITY,);
    expect(stackHeadroom(50, 0,),).toBe(Number.POSITIVE_INFINITY,);
    expect(stackHeadroom(50, -3,),).toBe(Number.POSITIVE_INFINITY,);
  });

  test("positive max_stack caps by the remaining headroom", () => {
    expect(stackHeadroom(3, 10,),).toBe(7,);
    expect(stackHeadroom(10, 10,),).toBe(0,);
    expect(stackHeadroom(12, 10,),).toBe(0,);
  });
});

describe("placeInLocation stacking", () => {
  test("stacks into an existing indistinguishable row", async () => {
    const item = uid();
    await insertItems(db, worldId, "Rations", "consumable", {
      id: item,
      stackable: StackableState.Stackable,
      max_stack: 10,
    } as never,);

    const svc = new ItemsService(db,);

    const firstId = await svc.placeInLocation(item, locationId, worldId, 5,);
    const secondId = await svc.placeInLocation(item, locationId, worldId, 3,);

    expect(secondId,).toBe(firstId,);

    const rows = await db.selectFrom("world_items",).select("quantity",).where("item_id", "=", item,).execute();
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.quantity,).toBe(8,);
  });

  test("stops at the cap and inserts a second row", async () => {
    const item = uid();
    await insertItems(db, worldId, "Arrows", "material", {
      id: item,
      stackable: StackableState.Stackable,
      max_stack: 6,
    } as never,);

    const svc = new ItemsService(db,);

    await svc.placeInLocation(item, locationId, worldId, 4,);
    await svc.placeInLocation(item, locationId, worldId, 4,);

    const rows = await db
      .selectFrom("world_items",)
      .select("quantity",)
      .where("item_id", "=", item,)
      .orderBy("quantity", "desc",)
      .execute();

    expect(rows.map((row,) => row.quantity),).toEqual([6, 2,],);
  });

  test("a full existing row gets a fresh second row", async () => {
    const item = uid();
    await insertItems(db, worldId, "Bones", "material", {
      id: item,
      stackable: StackableState.Stackable,
      max_stack: 5,
    } as never,);

    const svc = new ItemsService(db,);

    const firstId = await svc.placeInLocation(item, locationId, worldId, 5,);
    const secondId = await svc.placeInLocation(item, locationId, worldId, 2,);

    expect(secondId,).not.toBe(firstId,);

    const rows = await db
      .selectFrom("world_items",)
      .select(["id", "quantity",],)
      .where("item_id", "=", item,)
      .orderBy("quantity", "desc",)
      .execute();

    expect(rows.map((row,) => row.quantity),).toEqual([5, 2,],);
  });

  test("does not merge into a distinguishable row (visibility)", async () => {
    const item = uid();
    await insertItems(db, worldId, "Scrolls", "book", {
      id: item,
      stackable: StackableState.Stackable,
      max_stack: 10,
    } as never,);

    const svc = new ItemsService(db,);

    await svc.placeInLocation(item, locationId, worldId, 2, true,);
    await svc.placeInLocation(item, locationId, worldId, 3, false,);

    const rows = await db
      .selectFrom("world_items",)
      .select(["quantity", "visibility",],)
      .where("item_id", "=", item,)
      .execute();

    expect(rows,).toHaveLength(2,);
    expect(rows.map((row,) => row.quantity).sort((a, b,) => a - b),).toEqual([2, 3,],);
  });

  test("unique definitions never stack", async () => {
    const item = uid();
    await insertItems(db, worldId, "Amulet", "artifact", {
      id: item,
      stackable: StackableState.Unique,
      max_stack: 1,
    } as never,);

    const svc = new ItemsService(db,);

    const firstId = await svc.placeInLocation(item, locationId, worldId, 1,);
    const secondId = await svc.placeInLocation(item, locationId, worldId, 1,);

    expect(secondId,).not.toBe(firstId,);

    const rows = await db.selectFrom("world_items",).select("quantity",).where("item_id", "=", item,).execute();
    expect(rows,).toHaveLength(2,);
  });
});
