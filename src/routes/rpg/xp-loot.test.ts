/**
 * XP & Loot Routes tests.
 *
 * Covers XP award/history/level and loot generate/persist/table endpoints
 * over a real test DB (persistence paths) and pure handlers (generate/level).
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertLocations, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { xpLootRoutes, } from "./xp-loot";
import { xpLootTablesRoutes, } from "./xp-loot-tables";

const mockDb = {} as any;

describe("xpLootRoutes", () => {
  test("exports function", () => {
    expect(typeof xpLootRoutes,).toBe("function",);
  });

  test("returns Elysia plugin", () => {
    const plugin = xpLootRoutes({ database: mockDb, } as any,);
    expect(plugin,).toBeDefined();
  });
});

describe("XP & loot (auth-gated)", () => {
  let db: Kysely<DB>;
  let userId: string;
  let worldId: string;
  let unauthorizedWorldId: string;
  let unauthorizedLocationId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    userId = uid();
    await insertUsers(
      db,
      `user-${userId}`,
      "XPUser",
      { id: userId, role: "solo", status: "active", settings: "{}", } as never,
    );

    worldId = uid();
    await insertWorlds(db, userId, "XP World", { id: worldId, rpg_enabled: 1, rpg_xp: 1, rpg_loot: 1, } as never,);

    const otherOwnerId = uid();
    await insertUsers(
      db,
      `user-${otherOwnerId}`,
      "OtherOwner",
      { id: otherOwnerId, role: "solo", status: "active", settings: "{}", } as never,
    );

    unauthorizedWorldId = uid();
    await insertWorlds(db, otherOwnerId, "Foreign World", { id: unauthorizedWorldId, } as never,);
    unauthorizedLocationId = uid();
    await insertLocations(db, unauthorizedWorldId, "Foreign Drop Site", {
      id: unauthorizedLocationId,
    } as never,);

    await insertActors(db, userId, {
      id: "actor-xp",
      actor_type: "character",
      owner_id: userId,
      user_id: null,
      agent_type: "none",
      settings: "{}",
      row_version: 0,
      visibility: "private",
    } as never,);
  },);

  /**
   * @param actingUserId
   */
  function authedApp(actingUserId: string = userId, database: Kysely<DB> = db,): Elysia {
    return new Elysia({ name: "test-xp-auth", },)
      .derive({ as: "scoped", }, (_ctx,) => ({ userId: actingUserId, userRole: "user", }),)
      .use(xpLootRoutes({ database, } as any,),)
      .use(xpLootTablesRoutes({ database, } as any,),) as any;
  }

  /**
   * @param res
   */
  async function json<T,>(res: Response,): Promise<T> {
    return res.json() as T;
  }

  /**
   * @param targetWorldId
   * @param opts
   */
  function persistBody(
    targetWorldId: string,
    opts: { actorId?: string; locationId?: string; quantity?: number; name?: string; ledgerKey?: string } = {},
  ) {
    const quantity = opts.quantity ?? 1;
    const totalGoldValue = 10 * quantity;
    return {
      result: {
        drops: [{
          name: opts.name ?? "Guard Dropped Blade",
          description: "A test drop",
          type: "weapon",
          rarity: "common",
          quantity,
          goldValue: 10,
          totalGoldValue,
          metadata: {},
        },],
        totalGoldValue,
        hasRareDrop: false,
        worldItemIds: [],
      },
      worldId: targetWorldId,
      ...(opts.actorId ? { actorId: opts.actorId, } : {}),
      ...(opts.locationId ? { locationId: opts.locationId, } : {}),
      ...(opts.ledgerKey ? { ledgerKey: opts.ledgerKey, } : {}),
    };
  }

  /**
   * @param body
   */
  function postPersist(body: unknown,) {
    return authedApp().handle(
      new Request("http://localhost/api/rpg/loot/persist", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(body,),
      },),
    );
  }

  /**
   * @param overrides
   */
  function lootEntry(overrides: Record<string, unknown> = {},) {
    return {
      name: "Iron Sword",
      description: "A sturdy blade",
      type: "weapon",
      rarity: "common",
      weight: 10,
      minQuantity: 1,
      maxQuantity: 1,
      minLevel: 1,
      goldValue: 10,
      metadata: {},
      ...overrides,
    };
  }

  /**
   * @param body
   */
  function postGenerate(body: unknown,) {
    return authedApp().handle(
      new Request("http://localhost/api/rpg/loot/generate", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(body,),
      },),
    );
  }

  test("awards XP through the pipeline and persists the row + ledger", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request("http://localhost/api/rpg/xp/award", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          actorId: "actor-xp",
          amount: 300,
          source: "quest",
        },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await json<{ ledgerId: string; level: number; xp: number }>(res,);
    expect(typeof body.ledgerId,).toBe("string",);
    expect(body.xp,).toBe(300,);
    expect(body.level,).toBe(2,); // 300 XP hits the level-2 threshold

    const history = await app.handle(
      new Request(`http://localhost/api/rpg/xp/history?actorId=actor-xp`,),
    );

    expect(history.status,).toBe(200,);
    const { entries, } = await json<{ entries: { amount: number }[] }>(history,);
    expect(entries.some((e,) => e.amount === 300),).toBe(true,);
  });

  test("xp history clamps fractional/NaN/negative limits instead of 500ing", async () => {
    const app = authedApp();
    for (const qs of ["limit=2.5", "limit=abc", "limit=-5",]) {
      const res = await app.handle(
        new Request(`http://localhost/api/rpg/xp/history?actorId=actor-xp&${qs}`,),
      );

      expect(res.status,).toBe(200,);
    }

    const res = await app.handle(
      new Request("http://localhost/api/rpg/xp/history?actorId=actor-xp&limit=2.5",),
    );

    const body = await json<{ entries: unknown[] }>(res,);
    expect(body.entries.length,).toBeLessThanOrEqual(2,);
  });

  test("award rejects invalid amounts with 400", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request("http://localhost/api/rpg/xp/award", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ actorId: "actor-xp", amount: -5, source: "quest", },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("award 500 is static and hides driver errors", async () => {
    const failingDb = new Proxy(db, {
      get(target, prop, receiver,) {
        if (prop === "transaction") {
          return () => {
            throw new Error("SQLITE_ERROR: database is locked on xp_ledger",);
          };
        }

        const value = Reflect.get(target, prop, receiver,);
        return typeof value === "function" ? value.bind(target,) : value;
      },
    },);

    const res = await authedApp(userId, failingDb,).handle(
      new Request("http://localhost/api/rpg/xp/award", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ actorId: "actor-xp", amount: 10, source: "quest", },),
      },),
    );

    expect(res.status,).toBe(500,);
    const body = await json<{ error: string }>(res,);
    expect(body.error,).toBe("Internal server error",);
    expect(body.error,).not.toContain("SQLITE",);
    expect(body.error,).not.toContain("xp_ledger",);
  });

  test("computes level from XP", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request("http://localhost/api/rpg/xp/level", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ xp: 2700, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await json<{ level: number }>(res,);
    expect(body.level,).toBe(4,);
  });

  test("computes XP to next level", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request("http://localhost/api/rpg/xp/next", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ currentLevel: 1, currentXp: 0, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await json<{ xpToNextLevel: number }>(res,);
    expect(body.xpToNextLevel,).toBe(300,);
  });

  test("generates loot from entries", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request("http://localhost/api/rpg/loot/generate", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          entries: [{
            name: "Iron Sword",
            description: "A sturdy blade",
            type: "weapon",
            rarity: "common",
            weight: 10,
            minQuantity: 1,
            maxQuantity: 1,
            minLevel: 1,
            goldValue: 10,
            metadata: {},
          },],
          level: 3,
          dropCount: 1,
        },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await json<{ drops: unknown[] }>(res,);
    expect(Array.isArray(body.drops,),).toBe(true,);
  });

  test("persists generated loot to the world", async () => {
    const app = authedApp();
    const gen = await app.handle(
      new Request("http://localhost/api/rpg/loot/generate", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          entries: [{
            name: "Iron Sword",
            description: "A sturdy blade",
            type: "weapon",
            rarity: "common",
            weight: 10,
            minQuantity: 1,
            maxQuantity: 1,
            minLevel: 1,
            goldValue: 10,
            metadata: {},
          },],
          level: 3,
          dropCount: 1,
        },),
      },),
    );

    expect(gen.status,).toBe(200,);
    const generated = await json<{ drops: unknown[]; totalGoldValue: number; hasRareDrop: boolean }>(gen,);

    const res = await app.handle(
      new Request("http://localhost/api/rpg/loot/persist", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          result: { ...generated, worldItemIds: [], },
          worldId,
          actorId: "actor-xp",
        },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await json<{ worldItemIds: string[] }>(res,);
    expect(body.worldItemIds.length,).toBeGreaterThanOrEqual(1,);
  });

  test("persist dedupes repeated ledgerKey over HTTP and still works without one", async () => {
    const ledgerKey = `reward-${uid()}`;
    const body = persistBody(worldId, {
      actorId: "actor-xp",
      name: "Ledger Sword",
      ledgerKey,
    },);

    const first = await postPersist(body,);
    expect(first.status,).toBe(200,);
    const firstIds = (await json<{ worldItemIds: string[] }>(first,)).worldItemIds;
    expect(firstIds,).toHaveLength(1,);

    const second = await postPersist(body,);
    expect(second.status,).toBe(200,);
    const secondIds = (await json<{ worldItemIds: string[] }>(second,)).worldItemIds;
    expect(secondIds,).toEqual(firstIds,);

    const ledgerRows = await db
      .selectFrom("quest_reward_ledger",)
      .select("id",)
      .where("world_id", "=", worldId,)
      .where("ledger_key", "=", ledgerKey,)
      .execute();

    expect(ledgerRows,).toHaveLength(1,);

    const withoutKey = await postPersist(persistBody(worldId, {
      actorId: "actor-xp",
      name: "Unkeyed Sword",
    },),);

    expect(withoutKey.status,).toBe(200,);
    expect((await json<{ worldItemIds: string[] }>(withoutKey,)).worldItemIds,).toHaveLength(1,);
  });

  test("rejects persist into an unauthorized world and writes nothing", async () => {
    const res = await postPersist(persistBody(unauthorizedWorldId, {
      actorId: "actor-xp",
      name: "Forbidden Blade",
    },),);

    expect(res.status,).toBe(403,);
    expect(
      await db.selectFrom("items",).select("id",).where("world_id", "=", unauthorizedWorldId,).execute(),
    ).toEqual([],);

    expect(
      await db.selectFrom("world_items",).select("id",).where("world_id", "=", unauthorizedWorldId,)
        .execute(),
    ).toEqual([],);
  });

  test("rejects a location drop into an unauthorized world without an actorId", async () => {
    const res = await postPersist(persistBody(unauthorizedWorldId, {
      locationId: unauthorizedLocationId,
      name: "Forbidden Site Drop",
    },),);

    expect(res.status,).toBe(403,);
    expect(
      await db.selectFrom("items",).select("id",).where("world_id", "=", unauthorizedWorldId,).execute(),
    ).toEqual([],);

    expect(
      await db.selectFrom("world_items",).select("id",).where("world_id", "=", unauthorizedWorldId,)
        .execute(),
    ).toEqual([],);
  });

  test("rejects persist into a missing world with the helper's 404", async () => {
    const res = await postPersist(persistBody(uid(), { actorId: "actor-xp", },),);

    expect(res.status,).toBe(404,);
  });

  test("allows the world owner to make a location drop", async () => {
    const locationId = uid();
    await insertLocations(db, worldId, "Owner Drop Site", { id: locationId, } as never,);

    const res = await postPersist(persistBody(worldId, { locationId, name: "Owner Site Drop", },),);

    expect(res.status,).toBe(200,);
    const rows = await db.selectFrom("world_items",).select(["world_id", "location_id",],)
      .where("location_id", "=", locationId,).execute();

    expect(rows,).toEqual([{ world_id: worldId, location_id: locationId, },],);
  });

  test("creates a loot table", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request("http://localhost/api/rpg/loot/tables", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "Test Table", sourceType: "world", sourceId: worldId, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await json<{ id: string }>(res,);
    expect(typeof body.id,).toBe("string",);
  });

  test("rejects awards to worlds that opted out of XP", async () => {
    const gatedWorld = uid();
    await insertWorlds(db, userId, "No XP World", {
      id: gatedWorld,
      rpg_enabled: 1,
      rpg_xp: 0,
    } as never,);

    const app = authedApp();
    const res = await app.handle(
      new Request("http://localhost/api/rpg/xp/award", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          actorId: "actor-xp",
          amount: 300,
          source: "quest",
          worldId: gatedWorld,
        },),
      },),
    );

    expect(res.status,).toBe(403,);
  });

  test("rejects invalid XP amounts with a 400", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request("http://localhost/api/rpg/xp/award", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          actorId: "actor-xp",
          amount: -5,
          source: "quest",
        },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("rejects unauthenticated request", async () => {
    const app = new Elysia()
      .derive({ as: "scoped", }, () => ({ userId: null, userRole: null, }),)
      .use(xpLootRoutes({ database: db, } as any,),)
      .use(xpLootTablesRoutes({ database: db, } as any,),) as any;

    const res = await app.handle(
      new Request("http://localhost/api/rpg/xp/level", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ xp: 100, },),
      },),
    );

    expect(res.status,).toBe(401,);
  });

  test("loot generate rejects out-of-range dropCount", async () => {
    for (const dropCount of [0, 21, 1.5,]) {
      const res = await postGenerate({ entries: [lootEntry(),], level: 1, dropCount, },);
      expect(res.status,).toBe(422,);
    }
  });

  test("loot generate rejects out-of-range luckModifier", async () => {
    for (const luckModifier of [-101, 101, 0.5,]) {
      const res = await postGenerate({ entries: [lootEntry(),], level: 1, luckModifier, },);
      expect(res.status,).toBe(422,);
    }
  });

  test("loot generate rejects negative or fractional entry weight", async () => {
    for (const weight of [-1, 0.5,]) {
      const res = await postGenerate({ entries: [lootEntry({ weight, },),], level: 1, },);
      expect(res.status,).toBe(422,);
    }
  });

  test("loot generate rejects out-of-range entry minQuantity", async () => {
    for (const minQuantity of [0, 1001, 1.5,]) {
      const res = await postGenerate({ entries: [lootEntry({ minQuantity, },),], level: 1, },);
      expect(res.status,).toBe(422,);
    }
  });

  test("loot generate rejects out-of-range entry maxQuantity", async () => {
    for (const maxQuantity of [0, 1001, 1.5,]) {
      const res = await postGenerate({ entries: [lootEntry({ maxQuantity, },),], level: 1, },);
      expect(res.status,).toBe(422,);
    }
  });

  test("loot persist rejects out-of-range drop quantity", async () => {
    for (const quantity of [0, 1001, 1.5,]) {
      const res = await postPersist(persistBody(worldId, { actorId: "actor-xp", quantity, },),);
      expect(res.status,).toBe(422,);
    }
  });

  test("loot generate accepts inclusive boundary values", async () => {
    const res = await postGenerate({
      entries: [lootEntry({ weight: 0, minQuantity: 1, maxQuantity: 1000, },),],
      level: 1,
      dropCount: 20,
      luckModifier: 100,
    },);

    expect(res.status,).toBe(200,);
  });

  afterAll(async () => {
    await db.destroy();
  },);
});
