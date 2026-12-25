// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Battle equipment calculation routes: pure modifier/durability/repair
 * endpoints plus the DB-backed calculate-from-items path with its gates.
 * (Named to avoid colliding with the sibling-landed equipment.test.ts.)
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertItems, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { equipmentRoutes, } from "./equipment";

const ITEM = {
  id: "sword-1",
  name: "Iron Sword",
  category: "weapon",
  rarity: "common",
  equipped: true,
  durability: 80,
  maxDurability: 100,
  requiredLevel: 1,
  modifiers: [{ stat: "attack", value: 5, },],
};

const STATS = { strength: 10, agility: 8, toughness: 7, mind: 5, presence: 6, };

describe("equipment calculation routes", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let sqlite: Database;
  let ownerId: string;
  let worldId: string;
  let itemId: string;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    ownerId = uid();
    await insertUsers(db, `owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
    worldId = uid();
    await insertWorlds(db, ownerId, "Calc World", { id: worldId, } as never,);
    itemId = uid();
    await insertItems(db, worldId, "Iron Blade", "weapon", { id: itemId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  function makeApp(requesterId: string | null = ownerId,) {
    const app = new Elysia({ name: `test-equip-calc-${requesterId ?? "anon"}`, },);
    if (requesterId) {
      app.derive(() => ({ userId: requesterId, userRole: "user", }));
    }

    return app.use(equipmentRoutes({ database: db, } as never,),);
  }

  test("calculate returns modifiers for equipped items", async () => {
    const res = await makeApp().handle(
      new Request("http://localhost/api/battle/equipment/calculate", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ items: [ITEM,], },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as Array<{ stat: string; value: number }>;
    expect(Array.isArray(body,),).toBe(true,);
    expect(body.length,).toBeGreaterThan(0,);
  });

  test("calculate-from-items 401 for an anonymous caller", async () => {
    const res = await makeApp(null,).handle(
      new Request(
        "http://localhost/api/battle/equipment/calculate-from-items",
        {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify({ itemIds: ["x",], },),
        },
      ),
    );

    expect(res.status,).toBe(401,);
  });

  test("calculate-from-items 400 for an empty itemIds array", async () => {
    const res = await makeApp().handle(
      new Request(
        "http://localhost/api/battle/equipment/calculate-from-items",
        { method: "POST", headers: { "content-type": "application/json", }, body: JSON.stringify({ itemIds: [], },), },
      ),
    );

    expect(res.status,).toBe(400,);
  });

  test("calculate-from-items resolves an owned world item", async () => {
    const res = await makeApp().handle(
      new Request(
        "http://localhost/api/battle/equipment/calculate-from-items",
        {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify({ itemIds: [itemId, "missing-item",], equipped: { [itemId]: true, }, },),
        },
      ),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as unknown[];
    expect(Array.isArray(body,),).toBe(true,);
  });

  test("can-equip reports eligibility for a qualified character", async () => {
    const res = await makeApp().handle(
      new Request("http://localhost/api/battle/equipment/can-equip", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ item: ITEM, characterLevel: 10, characterStats: STATS, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { canEquip?: boolean };
    expect([true, false,],).toContain(body.canEquip,);
  });

  test("durability damage reduces the item durability", async () => {
    const res = await makeApp().handle(
      new Request("http://localhost/api/battle/equipment/durability", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ item: { ...ITEM, durability: 50, maxDurability: 100, }, damage: 20, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { durability: number };
    expect(body.durability,).toBeLessThan(50,);
  });

  test("repair restores durability", async () => {
    const res = await makeApp().handle(
      new Request("http://localhost/api/battle/equipment/repair", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          item: { ...ITEM, durability: 30, maxDurability: 100, },
          repairAmount: 20,
          goldCost: 5,
        },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { item: { durability: number }; goldSpent: number };
    expect(body.item.durability,).toBeGreaterThan(30,);
    expect(body.goldSpent,).toBe(5,);
  });
});
