// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/worlds/resource-node.test.ts — node reads, yield rolls, and write-back.
 *
 * The pure roll half lives in resource-core.test.ts; here the DB-backed
 * helpers get the determinism treatment: the rng is injected, so rollYield's
 * outcome is asserted exactly, never statistically.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { GatheringNodeType, ItemCategory, NodeInstanceState, QualityLevel, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertGatheringNodeDefs,
  insertGatheringNodeInstances,
  insertGatheringNodeMaterials,
  insertItems,
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../test-utils/insert-helpers";
import { toDate, } from "../utils/date";
import { type Rng, } from "./resource-core";
import { consumeNode, grantYield, loadNode, respawnDelaySeconds, rollYield, } from "./resource-node";

const T0 = toDate("2026-03-01T00:00:00.000Z",);
const NOW = T0.toISOString();
const WORLD = "w1";
const LOCATION = "loc1";
const ACTOR = "actor1";
const OTHER_WORLD = "w2";

let db: Kysely<DB>;

beforeEach(async () => {
  ({ db, } = await createTestDb());
  await insertUsers(db, "owner", "Owner", { id: "user-owner", },);
  await insertWorlds(db, "user-owner", "Test World", { id: WORLD, },);
  await insertWorlds(db, "user-owner", "Other World", { id: OTHER_WORLD, },);
  await insertLocations(db, WORLD, "Mine", { id: LOCATION, },);
  await insertActors(db, "Miner", { id: ACTOR, },);
},);

afterEach(async () => {
  await db.destroy();
},);

/** One node def, its instance, and its material rows; ids are fresh UUIDs. */
async function seedNode(options: {
  respawnSeconds?: number;
  instance?: { id?: string; remaining_amount?: number | null; state?: NodeInstanceState };
  materials?: Array<{
    itemId?: string;
    min_quantity?: number;
    max_quantity?: number;
    drop_chance?: number;
    sort_order?: number;
  }>;
} = {},): Promise<{ defId: string; instanceId: string; itemIds: string[] }> {
  const defId = await insertGatheringNodeDefs(
    db,
    WORLD,
    "Iron Vein",
    GatheringNodeType.OreVein,
    NOW,
    NOW,
    { respawn_time_seconds: options.respawnSeconds ?? 600, rarity: QualityLevel.Common, },
  );

  const materials = options.materials ?? [
    { min_quantity: 1, max_quantity: 1, drop_chance: 1, sort_order: 0, },
  ];

  const itemIds: string[] = [];
  for (const material of materials) {
    const itemId = material.itemId ??
      await insertItems(db, WORLD, `Material ${itemIds.length}`, ItemCategory.Material,);

    itemIds.push(itemId,);
    await insertGatheringNodeMaterials(db, defId, itemId, NOW, { ...material, },);
  }

  const instanceId = await insertGatheringNodeInstances(
    db,
    defId,
    WORLD,
    5,
    NOW,
    NOW,
    {
      id: options.instance?.id ?? crypto.randomUUID(),
      location_id: LOCATION,
      remaining_amount: options.instance?.remaining_amount === undefined
        ? 5
        : options.instance?.remaining_amount,
      state: options.instance?.state,
    },
  );

  return { defId, instanceId, itemIds, };
}

describe("loadNode", () => {
  test("returns the node scoped to its world", async () => {
    const { instanceId, } = await seedNode({},);

    const node = await loadNode(db, WORLD, instanceId,);

    expect(node.id,).toBe(instanceId,);
    expect(node.world_id,).toBe(WORLD,);
    expect(node.remaining_amount,).toBe(5,);
  });

  test("an unknown instance id is a not-found ResourceError", async () => {
    await expect(loadNode(db, WORLD, "no-such-node",),).rejects.toMatchObject({
      name: "ResourceError",
      code: "not-found",
    },);
  });

  test("a node in another world is invisible, not merely denied", async () => {
    const { instanceId, } = await seedNode({},);

    await expect(loadNode(db, OTHER_WORLD, instanceId,),).rejects.toMatchObject({
      code: "not-found",
    },);
  });

  test("a depleted node refuses to load with the depleted code", async () => {
    const { instanceId, } = await seedNode({ instance: { state: NodeInstanceState.Depleted, }, },);

    await expect(loadNode(db, WORLD, instanceId,),).rejects.toMatchObject({
      code: "depleted",
    },);
  });
});

describe("respawnDelaySeconds", () => {
  test("reads the def's respawn interval", async () => {
    const { defId, } = await seedNode({ respawnSeconds: 900, },);

    expect(await respawnDelaySeconds(db, defId,),).toBe(900,);
  });

  test("a missing def counts as zero delay", async () => {
    expect(await respawnDelaySeconds(db, "no-such-def",),).toBe(0,);
  });
});

describe("rollYield", () => {
  test("rolls every material in sort_order at the minimum when the rng reads 0", async () => {
    const { defId, itemIds, } = await seedNode({
      materials: [
        { min_quantity: 2, max_quantity: 6, drop_chance: 1, sort_order: 1, },
        { min_quantity: 1, max_quantity: 4, drop_chance: 1, sort_order: 0, },
      ],
    },);

    const zero: Rng = () => 0;

    expect(await rollYield(db, defId, zero,),).toEqual([
      { itemId: itemIds[1]!, quantity: 1, },
      { itemId: itemIds[0]!, quantity: 2, },
    ],);
  });

  test("a material whose roll meets its drop_chance is skipped", async () => {
    const { defId, itemIds, } = await seedNode({
      materials: [
        { min_quantity: 1, max_quantity: 1, drop_chance: 0.5, sort_order: 0, },
        { min_quantity: 3, max_quantity: 3, drop_chance: 0.5, sort_order: 1, },
      ],
    },);

    // First roll 0.5 >= 0.5 skips material 1; second roll 0.4 < 0.5 drops
    // material 2 at its fixed quantity.
    let roll = 0;
    const half: Rng = () => (roll++ === 0 ? 0.5 : 0.4);

    expect(await rollYield(db, defId, half,),).toEqual([
      { itemId: itemIds[1]!, quantity: 3, },
    ],);
  });

  test("quantity lands on min plus floor(rng * (span + 1))", async () => {
    const { defId, itemIds, } = await seedNode({
      materials: [{ min_quantity: 2, max_quantity: 6, drop_chance: 1, sort_order: 0, },],
    },);

    // 2 + floor(0.75 * 5) = 5.
    const threeQuarters: Rng = () => 0.75;

    expect(await rollYield(db, defId, threeQuarters,),).toEqual([
      { itemId: itemIds[0]!, quantity: 5, },
    ],);
  });

  test("a zero quantity material produces nothing even when it drops", async () => {
    const { defId, } = await seedNode({
      materials: [{ min_quantity: 0, max_quantity: 0, drop_chance: 1, sort_order: 0, },],
    },);

    const zero: Rng = () => 0;

    expect(await rollYield(db, defId, zero,),).toEqual([],);
  });

  test("a def with no materials yields nothing", async () => {
    const { defId, } = await seedNode({ materials: [], },);

    expect(await rollYield(db, defId, () => 0,),).toEqual([],);
  });
});

describe("consumeNode", () => {
  test("an infinite node returns null and writes nothing", async () => {
    const { instanceId, } = await seedNode({ instance: { remaining_amount: null, }, },);

    const remaining = await consumeNode(db, instanceId, { remaining_amount: null, current_uses: 5, }, NOW,);

    expect(remaining,).toBeNull();
    const row = await db.selectFrom("gathering_node_instances",).selectAll()
      .where("id", "=", instanceId,).executeTakeFirstOrThrow();

    expect(row.remaining_amount,).toBeNull();
    expect(row.updated_at,).toBe(NOW,);
  });

  test("a normal swing decrements both remaining and current_uses", async () => {
    const { instanceId, } = await seedNode({},);

    const remaining = await consumeNode(db, instanceId, { remaining_amount: 5, current_uses: 5, }, NOW,);

    expect(remaining,).toBe(4,);
    const row = await db.selectFrom("gathering_node_instances",).selectAll()
      .where("id", "=", instanceId,).executeTakeFirstOrThrow();

    expect(row.remaining_amount,).toBe(4,);
    expect(row.current_uses,).toBe(4,);
    expect(row.state,).toBe(NodeInstanceState.Available,);
  });

  test("taking the last unit marks the node depleted and stamps its respawn", async () => {
    const respawnSeconds = 600;
    const { instanceId, } = await seedNode({ instance: { remaining_amount: 1, }, respawnSeconds, },);

    const remaining = await consumeNode(db, instanceId, { remaining_amount: 1, current_uses: 1, }, NOW,);

    expect(remaining,).toBe(0,);
    const row = await db.selectFrom("gathering_node_instances",).selectAll()
      .where("id", "=", instanceId,).executeTakeFirstOrThrow();

    expect(row.state,).toBe(NodeInstanceState.Depleted,);
    expect(row.respawn_at,).toBe(new Date(T0.getTime() + respawnSeconds * 1000,).toISOString(),);
  });

  test("a row already spent by a concurrent attempt refuses as depleted", async () => {
    const { instanceId, } = await seedNode({ instance: { remaining_amount: 0, }, },);

    await expect(
      consumeNode(db, instanceId, { remaining_amount: 0, current_uses: 1, }, NOW,),
    ).rejects.toMatchObject({ name: "ResourceError", code: "depleted", },);
  });
});

describe("grantYield", () => {
  test("hands each produced entry to the actor as a world_items instance", async () => {
    const itemA = await insertItems(db, WORLD, "Iron Ore", ItemCategory.Material,);
    const itemB = await insertItems(db, WORLD, "Copper Ore", ItemCategory.Material,);

    await grantYield(db, WORLD, ACTOR, [
      { itemId: itemA, quantity: 3, },
      { itemId: itemB, quantity: 1, },
    ],);

    const rows = await db.selectFrom("world_items",).selectAll()
      .where("owner_actor_id", "=", ACTOR,).execute();

    expect(
      rows.map((row,) => ({ itemId: row.item_id, quantity: row.quantity, })).sort((a, b,) =>
        a.itemId.localeCompare(b.itemId,)
      ),
    ).toEqual([
      { itemId: itemA, quantity: 3, },
      { itemId: itemB, quantity: 1, },
    ].sort((a, b,) => a.itemId.localeCompare(b.itemId,)),);

    expect(rows.every((row,) => row.world_id === WORLD && row.location_id === null),).toBe(true,);
  });

  test("an empty yield grants nothing", async () => {
    await grantYield(db, WORLD, ACTOR, [],);

    expect(await db.selectFrom("world_items",).selectAll().execute(),).toEqual([],);
  });
});
