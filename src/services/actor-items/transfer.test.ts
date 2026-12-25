// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor Items transfer — coverage tests for the input-validation guards
 * and the target-stacking path of `transferItems`.
 *
 * The guards reject self-transfer and non-positive / non-integer quantities
 * before any DB read. The stacking path is the "existing identical item on
 * target" branch (different code path from "no existing item, insert new row").
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { StackableState, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActorItems,
  insertActors,
  insertItems,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { transferItems, } from "./transfer";

let db: Kysely<DB>;
let fromActor: string;
let toActor: string;
let itemId: string;

beforeAll(async () => {
  ({ db, } = await createTestDb());
  const userId = uid();
  await insertUsers(db, `u-${userId}`, "Transfer Owner", {
    id: userId as never,
    role: "solo" as never,
    status: "active" as never,
    settings: "{}" as never,
  },);

  fromActor = uid();
  toActor = uid();
  await insertActors(db, "Source", {
    id: fromActor as never,
    actor_type: "character" as never,
    user_id: userId,
    owner_id: userId,
    agent_type: "ai" as never,
    settings: "{}" as never,
  },);

  await insertActors(db, "Target", {
    id: toActor as never,
    actor_type: "character" as never,
    user_id: userId,
    owner_id: userId,
    agent_type: "ai" as never,
    settings: "{}" as never,
  },);

  // Seed an item with 10 quantity for the source actor.
  await insertActorItems(db, fromActor, "Healing Potion", "consumable", { quantity: 10, },);
  const rows = await db
    .selectFrom("actor_items",)
    .select("id",)
    .where("actor_id", "=", fromActor,)
    .execute();

  itemId = rows[0]!.id;
},);

afterAll(async () => {
  await db.destroy();
},);

describe("transferItems — input validation", () => {
  test("rejects transfer when from === to (same actor)", async () => {
    await expect(transferItems(db, fromActor, fromActor, itemId, 1,),).rejects.toMatchObject({
      tag: "actor-item-self-transfer",
    },);
  });

  test("rejects quantity = 0", async () => {
    await expect(transferItems(db, fromActor, toActor, itemId, 0,),).rejects.toMatchObject({
      tag: "actor-item-invalid-quantity",
    },);
  });

  test("rejects quantity < 0", async () => {
    await expect(transferItems(db, fromActor, toActor, itemId, -1,),).rejects.toMatchObject({
      tag: "actor-item-invalid-quantity",
    },);
  });

  test("rejects non-integer quantity (1.5)", async () => {
    await expect(transferItems(db, fromActor, toActor, itemId, 1.5,),).rejects.toMatchObject({
      tag: "actor-item-invalid-quantity",
    },);
  });

  test("rejects NaN quantity", async () => {
    await expect(transferItems(db, fromActor, toActor, itemId, Number.NaN,),).rejects.toMatchObject({
      tag: "actor-item-invalid-quantity",
    },);
  });

  test("rejects Infinity quantity", async () => {
    await expect(transferItems(db, fromActor, toActor, itemId, Number.POSITIVE_INFINITY,),).rejects.toMatchObject({
      tag: "actor-item-invalid-quantity",
    },);
  });

  test("validation guards run before any DB read (no item lookup)", async () => {
    // Even with a non-existent itemId, validation runs first.
    await expect(transferItems(db, fromActor, toActor, "no-such-id", 0,),).rejects.toMatchObject({
      tag: "actor-item-invalid-quantity",
    },);
  });
});

describe("transferItems — target stacking", () => {
  test("stacks onto existing identical target item by incrementing quantity", async () => {
    // Pre-seed an identical item on the target with quantity 2.
    await insertActorItems(db, toActor, "Healing Potion", "consumable", { quantity: 2, },);
    const targetRows = await db
      .selectFrom("actor_items",)
      .select(["id", "quantity",],)
      .where("actor_id", "=", toActor,)
      .where("name", "=", "Healing Potion",)
      .execute();

    const targetId = targetRows[0]!.id;
    const beforeQty = targetRows[0]!.quantity;

    const result = await transferItems(db, fromActor, toActor, itemId, 3,);
    expect(result.ok,).toBe(true,);
    expect(result.transferred,).toBe(3,);

    const after = await db
      .selectFrom("actor_items",)
      .select("quantity",)
      .where("id", "=", targetId,)
      .executeTakeFirst();

    expect(after?.quantity,).toBe(beforeQty + 3,);

    const sourceAfter = await db
      .selectFrom("actor_items",)
      .select("quantity",)
      .where("id", "=", itemId,)
      .executeTakeFirst();

    expect(sourceAfter?.quantity,).toBe(10 - 3,);

    // No duplicate row inserted on the target.
    const allTargetRows = await db
      .selectFrom("actor_items",)
      .select("id",)
      .where("actor_id", "=", toActor,)
      .where("name", "=", "Healing Potion",)
      .execute();

    expect(allTargetRows.length,).toBe(1,);
  });
});

describe("transferItems — definition stack cap", () => {
  test("overflow splits at the definition max_stack cap", async () => {
    const worldId = uid();
    await insertUsers(db, `uu-${worldId}`, "Cap Owner", { id: `uu-${worldId}`, } as never,);
    await insertWorlds(db, `uu-${worldId}`, "Cap World", { id: worldId, } as never,);
    const defId = await insertItems(db, worldId, "Capped Crate", "misc", {
      stackable: StackableState.Stackable,
      max_stack: 4,
    },);

    const sourceId = await insertActorItems(db, fromActor, "Capped Crate", "misc", {
      quantity: 10,
      item_id: defId,
    },);

    await insertActorItems(db, toActor, "Capped Crate", "misc", {
      quantity: 2,
      item_id: defId,
    },);

    const result = await transferItems(db, fromActor, toActor, sourceId, 10,);
    expect(result.ok,).toBe(true,);
    expect(result.transferred,).toBe(10,);

    const quantities = await db
      .selectFrom("actor_items",)
      .select("quantity",)
      .where("actor_id", "=", toActor,)
      .where("name", "=", "Capped Crate",)
      .orderBy("quantity", "desc",)
      .execute();

    expect(quantities.map((row,) => row.quantity),).toEqual([4, 4, 4,],);
  });

  test("unique definitions never merge into the destination row", async () => {
    const worldId = uid();
    await insertUsers(db, `uu-${worldId}`, "Cap Owner", { id: `uu-${worldId}`, } as never,);
    await insertWorlds(db, `uu-${worldId}`, "Unique World", { id: worldId, } as never,);
    const defId = await insertItems(db, worldId, "Sealed Relic", "misc", {
      stackable: StackableState.Unique,
      max_stack: 1,
    },);

    const sourceId = await insertActorItems(db, fromActor, "Sealed Relic", "misc", {
      quantity: 1,
      item_id: defId,
    },);

    await insertActorItems(db, toActor, "Sealed Relic", "misc", {
      quantity: 1,
      item_id: defId,
    },);

    const result = await transferItems(db, fromActor, toActor, sourceId, 1,);
    expect(result.ok,).toBe(true,);

    const rows = await db
      .selectFrom("actor_items",)
      .select("quantity",)
      .where("actor_id", "=", toActor,)
      .where("name", "=", "Sealed Relic",)
      .execute();

    expect(rows,).toHaveLength(2,);
    expect(rows.every((row,) => row.quantity === 1),).toBe(true,);
  });

  test("a row without an items link transfers without a cap", async () => {
    const sourceId = await insertActorItems(db, fromActor, "Loose Stack", "misc", {
      quantity: 25,
    },);

    await insertActorItems(db, toActor, "Loose Stack", "misc", { quantity: 5, },);

    const result = await transferItems(db, fromActor, toActor, sourceId, 25,);
    expect(result.ok,).toBe(true,);
    expect(result.transferred,).toBe(25,);

    const rows = await db
      .selectFrom("actor_items",)
      .select("quantity",)
      .where("actor_id", "=", toActor,)
      .where("name", "=", "Loose Stack",)
      .execute();

    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.quantity,).toBe(30,);
  });
});

describe("transferItems — full-quantity transfer", () => {
  test("deletes the source row when the full quantity moves (no zero-quantity orphan)", async () => {
    await insertActorItems(db, fromActor, "Solo Scroll", "consumable", { quantity: 4, },);
    const rows = await db
      .selectFrom("actor_items",)
      .select("id",)
      .where("actor_id", "=", fromActor,)
      .where("name", "=", "Solo Scroll",)
      .execute();

    const soloId = rows[0]!.id;

    const result = await transferItems(db, fromActor, toActor, soloId, 4,);
    expect(result.ok,).toBe(true,);
    expect(result.transferred,).toBe(4,);

    // Source row is gone — not left behind with quantity 0.
    const sourceAfter = await db
      .selectFrom("actor_items",)
      .select("id",)
      .where("id", "=", soloId,)
      .executeTakeFirst();

    expect(sourceAfter,).toBeUndefined();

    // Target holds the moved quantity in a single row.
    const targetRows = await db
      .selectFrom("actor_items",)
      .select("quantity",)
      .where("actor_id", "=", toActor,)
      .where("name", "=", "Solo Scroll",)
      .execute();

    expect(targetRows.length,).toBe(1,);
    expect(targetRows[0]!.quantity,).toBe(4,);
  });

  describe("transferItems — transaction atomicity", () => {
    test("a failed target insert rolls back the source deduction", async () => {
      await insertActorItems(db, fromActor, "Ghost Rune", "consumable", { quantity: 5, },);
      const rows = await db
        .selectFrom("actor_items",)
        .select("id",)
        .where("actor_id", "=", fromActor,)
        .where("name", "=", "Ghost Rune",)
        .execute();

      const runeId = rows[0]!.id;
      // toActorId has an FK to actors.id, so the target INSERT fails after the
      // source UPDATE has already run inside the transaction.
      const missing = uid();

      await expect(
        transferItems(db, fromActor, missing, runeId, 2,),
      ).rejects.toThrow();

      const sourceAfter = await db
        .selectFrom("actor_items",)
        .select("quantity",)
        .where("id", "=", runeId,)
        .executeTakeFirst();

      // The whole point: the deduction was rolled back, not left applied.
      expect(sourceAfter?.quantity,).toBe(5,);
    });
  });
});
