// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Battle Equipment loot route tests.
 *
 * Regression coverage for BUG-battle-equipment-loot-no-auth-guard:
 * the loot POST handler previously had no authentication or ownership
 * guards, so any unauthenticated caller could mint `world_items` rows
 * into any world / actor / location by sending `worldId` + a
 * destination. The handler now requires a session user, asserts
 * caller ownership of `worldId` (and `actorId` if supplied), and
 * verifies `locationId` belongs to the supplied `worldId` before
 * persisting.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertItems,
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { equipmentRoutes, } from "./equipment";
import { claimLootRoll, lootWritebackRoutes, persistRolledLoot, } from "./loot-writeback";

/**
 * Battle Equipment loot route tests.
 *
 * Regression coverage for BUG-battle-equipment-loot-no-auth-guard:
 * the loot POST handler previously had no authentication or ownership
 * guards, so any unauthenticated caller could mint `world_items` rows
 * into any world / actor / location by sending `worldId` + a
 * destination. The handler now requires a session user, asserts
 * caller ownership of `worldId` (and `actorId` if supplied), and
 * verifies `locationId` belongs to the supplied `worldId` before
 * persisting.
 */

describe("battle equipmentRoutes /loot auth", () => {
  let db: Kysely<DB>;
  let userId: string;
  let otherUserId: string;
  let worldId: string;
  let otherWorldId: string;
  let actorId: string;
  let otherActorId: string;
  let locationId: string;
  let crossWorldLocationId: string;
  let itemDefId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    userId = uid();
    otherUserId = uid();
    await insertUsers(
      db,
      `user-${userId}`,
      "Looter",
      { id: userId, role: "solo", status: "active", settings: "{}", } as never,
    );

    await insertUsers(
      db,
      `user-${otherUserId}`,
      "Intruder",
      { id: otherUserId, role: "solo", status: "active", settings: "{}", } as never,
    );

    worldId = uid();
    otherWorldId = uid();
    await insertWorlds(db, userId, "Owner World", { id: worldId, } as never,);
    await insertWorlds(db, otherUserId, "Foreign World", { id: otherWorldId, } as never,);
    actorId = uid();
    otherActorId = uid();
    await insertActors(db, "Hero", { id: actorId, user_id: userId, } as never,);
    await insertActors(db, "Stranger Hero", { id: otherActorId, user_id: otherUserId, } as never,);
    locationId = uid();
    crossWorldLocationId = uid();
    await insertLocations(db, worldId, "Owner Cave", { id: locationId, } as never,);
    await insertLocations(db, otherWorldId, "Foreign Cave", { id: crossWorldLocationId, } as never,);
    itemDefId = uid();
    await insertItems(db, worldId, "Iron Ore", "material", {
      id: itemDefId,
      rarity: "common",
      properties: "{}",
    } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  /**
   * @param actingUserId
   */
  function authedApp(actingUserId: string | null = userId,): Elysia {
    const base = new Elysia({ name: "test-loot-auth", },);
    if (actingUserId !== null) {
      base.derive({ as: "scoped", }, (_ctx,) => ({
        userId: actingUserId,
        userRole: "user",
      }),);
    }

    return base.use(equipmentRoutes({ database: db, config: {} as never, },),) as any;
  }

  /**
   * @param res
   */
  async function json(res: Response,) {
    return res.json() as unknown;
  }

  /**
  /**
   * @param destination
   */
  function bodyFor(destination: { actorId?: string; locationId?: string }, rollId?: string,): string {
    return JSON.stringify({
      lootTable: [{
        itemId: itemDefId,
        dropChance: 100,
        minQuantity: 1,
        maxQuantity: 1,
        requiredLevel: 1,
      },],
      monsterLevel: 5,
      worldId,
      ...destination,
      ...(rollId ? { rollId, } : {}),
    },);
  }

  test("anonymous request to /loot persistence path returns 401", async () => {
    const app = authedApp(null,);
    const res = await app.handle(
      new Request("http://localhost/api/battle/equipment/loot", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: bodyFor({ actorId, },),
      },),
    );

    expect(res.status,).toBe(401,);
    // No `world_items` row should have been minted.
    const minted = await db.selectFrom("world_items",)
      .select("id",)
      .where("owner_actor_id", "=", actorId,)
      .execute();

    expect(minted,).toHaveLength(0,);
  });

  test("authenticated caller targeting foreign world returns 403", async () => {
    const app = authedApp(userId,);
    const res = await app.handle(
      new Request("http://localhost/api/battle/equipment/loot", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          lootTable: [{
            itemId: itemDefId,
            dropChance: 100,
            minQuantity: 1,
            maxQuantity: 1,
            requiredLevel: 1,
          },],
          monsterLevel: 5,
          worldId: otherWorldId,
          actorId: otherActorId,
        },),
      },),
    );

    expect(res.status,).toBe(403,);
    const minted = await db.selectFrom("world_items",)
      .select("id",)
      .where("owner_actor_id", "=", otherActorId,)
      .execute();

    expect(minted,).toHaveLength(0,);
  });

  test("authenticated caller targeting foreign actor in own world returns 403", async () => {
    const app = authedApp(userId,);
    const res = await app.handle(
      new Request("http://localhost/api/battle/equipment/loot", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          lootTable: [{
            itemId: itemDefId,
            dropChance: 100,
            minQuantity: 1,
            maxQuantity: 1,
            requiredLevel: 1,
          },],
          monsterLevel: 5,
          worldId,
          actorId: otherActorId,
        },),
      },),
    );

    expect(res.status,).toBe(403,);
    const minted = await db.selectFrom("world_items",)
      .select("id",)
      .where("owner_actor_id", "=", otherActorId,)
      .execute();

    expect(minted,).toHaveLength(0,);
  });

  test("authenticated caller targeting cross-world location returns 400", async () => {
    const app = authedApp(userId,);
    const res = await app.handle(
      new Request("http://localhost/api/battle/equipment/loot", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          lootTable: [{
            itemId: itemDefId,
            dropChance: 100,
            minQuantity: 1,
            maxQuantity: 1,
            requiredLevel: 1,
          },],
          monsterLevel: 5,
          worldId,
          locationId: crossWorldLocationId,
        },),
      },),
    );

    expect(res.status,).toBe(400,);
    const minted = await db.selectFrom("world_items",)
      .select("id",)
      .where("location_id", "=", crossWorldLocationId,)
      .execute();

    expect(minted,).toHaveLength(0,);
  });

  test("authenticated caller targeting unknown location returns 404", async () => {
    const app = authedApp(userId,);
    const res = await app.handle(
      new Request("http://localhost/api/battle/equipment/loot", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          lootTable: [{
            itemId: itemDefId,
            dropChance: 100,
            minQuantity: 1,
            maxQuantity: 1,
            requiredLevel: 1,
          },],
          monsterLevel: 5,
          worldId,
          locationId: "nonexistent-location",
        },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("happy path: owner mints loot to own actor and persists rows", async () => {
    const app = authedApp(userId,);
    const res = await app.handle(
      new Request("http://localhost/api/battle/equipment/loot", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: bodyFor({ actorId, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const data = (await json(res,)) as { loot: unknown[]; worldItemIds: string[] };
    expect(data.worldItemIds.length,).toBeGreaterThanOrEqual(1,);
    const minted = await db.selectFrom("world_items",)
      .select("id",)
      .where("id", "in", data.worldItemIds,)
      .execute();

    expect(minted,).toHaveLength(data.worldItemIds.length,);
  });

  test("happy path: owner mints loot to own location and persists rows", async () => {
    const app = authedApp(userId,);
    const res = await app.handle(
      new Request("http://localhost/api/battle/equipment/loot", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: bodyFor({ locationId, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const data = (await json(res,)) as { loot: unknown[]; worldItemIds: string[] };
    expect(data.worldItemIds.length,).toBeGreaterThanOrEqual(1,);
    const minted = await db.selectFrom("world_items",)
      .select(["id", "location_id", "world_id",],)
      .where("id", "in", data.worldItemIds,)
      .execute();

    expect(minted,).toHaveLength(data.worldItemIds.length,);
    for (const row of minted) {
      expect(row.location_id,).toBe(locationId,);
      expect(row.world_id,).toBe(worldId,);
    }
  });

  test("non-persistence branch (no worldId) still works without auth", async () => {
    const app = authedApp(null,);
    const res = await app.handle(
      new Request("http://localhost/api/battle/equipment/loot", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          lootTable: [{
            itemId: itemDefId,
            dropChance: 100,
            minQuantity: 1,
            maxQuantity: 1,
            requiredLevel: 1,
          },],
          monsterLevel: 5,
        },),
      },),
    );

    const data = (await json(res,)) as unknown[];
    expect(Array.isArray(data,),).toBe(true,);
  });

  test("repeat POST with same rollId returns 409 and mints once", async () => {
    const app = authedApp(userId,);
    const rollId = `roll-${uid()}`;
    const url = "http://localhost/api/battle/equipment/loot";
    const first = await app.handle(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: bodyFor({ actorId, }, rollId,),
      },),
    );

    expect(first.status,).toBe(200,);
    const data = (await json(first,)) as { loot: unknown[]; worldItemIds: string[] };
    expect(data.worldItemIds.length,).toBeGreaterThanOrEqual(1,);
    const before = await db.selectFrom("world_items",).select("id",).execute();
    const repeat = await app.handle(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: bodyFor({ actorId, }, rollId,),
      },),
    );

    expect(repeat.status,).toBe(409,);
    const after = await db.selectFrom("world_items",).select("id",).execute();
    expect(after.length,).toBe(before.length,);
  });

  test("fresh rollId mints again", async () => {
    const app = authedApp(userId,);
    const url = "http://localhost/api/battle/equipment/loot";
    for (const rollId of [`roll-${uid()}`, `roll-${uid()}`,]) {
      const res = await app.handle(
        new Request(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: bodyFor({ locationId, }, rollId,),
        },),
      );

      expect(res.status,).toBe(200,);
    }
  });

  test("claimLootRoll is scoped by world", async () => {
    const rollId = `roll-${uid()}`;
    await expect(claimLootRoll(db, { worldId, actorId, rollId, },),).resolves.toBe(true,);
    await expect(claimLootRoll(db, { worldId, actorId, rollId, },),).resolves.toBe(false,);
    await expect(claimLootRoll(db, { worldId: otherWorldId, rollId, },),).resolves.toBe(true,);
  });

  test("an absent rollId is auto-generated, shared by the roll, and returned", async () => {
    const app = authedApp(userId,);
    const url = "http://localhost/api/battle/equipment/loot";
    const first = await app.handle(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: bodyFor({ actorId, },),
      },),
    );

    expect(first.status,).toBe(200,);
    const data = (await json(first,)) as { loot: unknown[]; worldItemIds: string[]; rollId: unknown };
    expect(typeof data.rollId,).toBe("string",);
    expect((data.rollId as string).length,).toBeGreaterThan(0,);
    expect(data.worldItemIds.length,).toBeGreaterThanOrEqual(1,);

    // Every entry of one roll shares the single generated id: replaying the
    // returned id is refused as a duplicate instead of double-minting.
    const before = await db.selectFrom("world_items",).select("id",).execute();
    const repeat = await app.handle(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: bodyFor({ actorId, }, data.rollId as string,),
      },),
    );

    expect(repeat.status,).toBe(409,);
    const after = await db.selectFrom("world_items",).select("id",).execute();
    expect(after.length,).toBe(before.length,);

    // A second id-less roll gets its own fresh id and mints again.
    const second = await app.handle(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: bodyFor({ actorId, },),
      },),
    );

    expect(second.status,).toBe(200,);
    const secondData = (await json(second,)) as { rollId: string };
    expect(secondData.rollId,).not.toBe(data.rollId,);
  });

  // both sides kept: dev rollId-validation test, then lane writeback-dedupe test.
  test("unbounded rollId is rejected before any mint", async () => {
    const app = authedApp(userId,);
    const before = await db.selectFrom("world_items",)
      .select("id",)
      .where("owner_actor_id", "=", actorId,)
      .execute();

    const res = await app.handle(
      new Request("http://localhost/api/battle/equipment/loot", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: bodyFor({ actorId, }, "bad:roll/id",),
      },),
    );

    expect(res.status,).toBe(400,);
    const after = await db.selectFrom("world_items",)
      .select("id",)
      .where("owner_actor_id", "=", actorId,)
      .execute();

    expect(after,).toHaveLength(before.length,);
  });

  test("persistRolledLoot dedupes the service writeback leg by rollId", async () => {
    const rollId = `battle-${uid()}`;
    const loot = [{ itemId: itemDefId, quantity: 1, },];
    const before = await db.selectFrom("world_items",).select("id",).execute();

    const first = await persistRolledLoot(db, { loot, worldId, locationId, rollId, },);
    expect(first.status,).toBe(200,);
    const repeat = await persistRolledLoot(db, { loot, worldId, locationId, rollId, },);
    expect(repeat.status,).toBe(409,);

    const after = await db.selectFrom("world_items",).select("id",).execute();
    expect(after.length,).toBe(before.length + 1,);
  });

  test("a failed mint rolls back the claim so the same rollId can retry", async () => {
    const rollId = `retry-${uid()}`;
    const badLoot = [{ itemId: "no-such-item-def", quantity: 1, },];
    const goodLoot = [{ itemId: itemDefId, quantity: 1, },];

    const failed = await persistRolledLoot(db, { loot: badLoot, worldId, locationId, rollId, },);
    expect(failed.status,).toBe(500,);

    const claims = await db.selectFrom("world_event_log",)
      .select("id",)
      .where("dedupe_key", "=", `loot:${worldId}:${rollId}`,)
      .execute();

    expect(claims,).toHaveLength(0,);

    const retry = await persistRolledLoot(db, { loot: goodLoot, worldId, locationId, rollId, },);
    expect(retry.status,).toBe(200,);
    const repeat = await persistRolledLoot(db, { loot: goodLoot, worldId, locationId, rollId, },);
    expect(repeat.status,).toBe(409,);
  });

  test("lootWritebackRoutes standalone mount serves the no-persistence roll branch", async () => {
    const app = new Elysia().use(lootWritebackRoutes({ database: db, config: {} as never, },),);
    const before = await db.selectFrom("world_items",).select("id",).execute();

    const res = await app.handle(
      new Request("http://localhost/api/battle/equipment/loot", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          lootTable: [{
            itemId: itemDefId,
            dropChance: 100,
            minQuantity: 1,
            maxQuantity: 1,
            requiredLevel: 1,
          },],
          monsterLevel: 5,
        },),
      },),
    );

    expect(res.status,).toBe(200,);
    expect(await res.text(),).toContain(itemDefId,);
    const after = await db.selectFrom("world_items",).select("id",).execute();

    expect(after.length,).toBe(before.length,);
  });
});

describe("battle equipmentRoutes pure calculation routes auth", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  /**
   * @param actingUserId
   */
  function authedApp(actingUserId: string,): Elysia {
    const base = new Elysia({ name: `test-equip-pure-${actingUserId}`, },);
    if (actingUserId !== "anon") {
      base.derive({ as: "scoped", }, (_ctx,) => ({
        userId: actingUserId,
        userRole: "user",
      }),);
    }

    return base.use(equipmentRoutes({ database: db, config: {} as never, },),) as any;
  }

  const item = {
    id: "item-1",
    name: "Sword",
    modifiers: [],
    durability: 50,
    maxDurability: 100,
    equipped: false,
    requiredLevel: 1,
    description: "",
  };

  test("anonymous POST to each pure route returns 401", async () => {
    const app = authedApp("anon",);
    const cases: [string, string,][] = [
      ["/calculate", JSON.stringify({ items: [item,], },),],
      ["/can-equip", JSON.stringify({ item, characterLevel: 1, characterStats: {}, },),],
      ["/durability", JSON.stringify({ item, damage: 5, },),],
      ["/repair", JSON.stringify({ item, repairAmount: 5, goldCost: 1, },),],
    ];

    for (const [route, body,] of cases) {
      const res = await app.handle(
        new Request(`http://localhost/api/battle/equipment${route}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body,
        },),
      );

      expect(res.status,).toBe(401,);
    }
  });

  test("malformed body returns 422 instead of 500", async () => {
    const app = authedApp("user-1",);
    const res = await app.handle(
      new Request("http://localhost/api/battle/equipment/calculate", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ nope: true, },),
      },),
    );

    expect(res.status,).toBe(422,);
  });

  test("authenticated calculate returns modifiers", async () => {
    const app = authedApp("user-1",);
    const res = await app.handle(
      new Request("http://localhost/api/battle/equipment/calculate", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ items: [item,], },),
      },),
    );

    expect(res.status,).toBe(200,);
  });
});
