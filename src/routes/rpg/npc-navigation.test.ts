/**
 * NPC Navigation Routes tests.
 *
 * Mounts the NPC navigation routes behind a stub auth middleware and
 * exercises state get/update, pattern set, move, and tick over a real test
 * DB. Verifies actor-ownership gating (403 for non-owners).
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertLocationEdges,
  insertLocations,
  insertNpcStates,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { npcNavigationRoutes, } from "./npc-navigation";

const mockDb = {} as any;

describe("npcNavigationRoutes", () => {
  test("exports function", () => {
    expect(typeof npcNavigationRoutes,).toBe("function",);
  });

  test("returns Elysia plugin", () => {
    const plugin = npcNavigationRoutes({ database: mockDb, config: {} as never, },);
    expect(plugin,).toBeDefined();
  });
});

describe("npc navigation (auth-gated)", () => {
  let db: Kysely<DB>;
  let userId: string;
  let worldId: string;
  let actorId: string;
  let locationId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    userId = uid();
    await insertUsers(
      db,
      `user-${userId}`,
      "Navigator",
      { id: userId, role: "solo", status: "active", settings: "{}", } as never,
    );

    worldId = uid();
    await insertWorlds(db, userId, "Nav World", { id: worldId, } as never,);
    actorId = uid();
    await insertActors(db, "Nav NPC", { id: actorId, owner_id: userId, } as never,);
    locationId = uid();
    await insertLocations(db, worldId, "Nav Location", { id: locationId, } as never,);
    await insertNpcStates(db, actorId, worldId, { location_id: null, },);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  /**
   * @param actingUserId
   */
  function authedApp(actingUserId: string = userId,): Elysia {
    return new Elysia({ name: "test-npc-nav-auth", },)
      .derive({ as: "scoped", }, (_ctx,) => ({ userId: actingUserId, userRole: "user", }),)
      .use(npcNavigationRoutes({ database: db, config: {} as never, },),) as any;
  }

  /**
   * @param res
   */
  async function json(res: Response,): Promise<unknown> {
    return res.json() as unknown;
  }

  test("get movement state", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/npc-navigation/actors/${actorId}/state?worldId=${worldId}`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { actorId?: string };
    expect(body.actorId,).toBe(actorId,);
  });

  test("update movement state", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/npc-navigation/actors/${actorId}/state`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ worldId, updates: { speed: 3, }, },),
      },),
    );

    expect(res.status,).toBe(200,);
  });

  test("set movement pattern", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/npc-navigation/actors/${actorId}/pattern`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ worldId, pattern: "patrol", },),
      },),
    );

    expect(res.status,).toBe(200,);
  });

  test("move to location", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/npc-navigation/actors/${actorId}/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ worldId, targetLocationId: locationId, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { success?: boolean };
    expect(body.success,).toBe(true,);
  });

  test("process movement tick", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/npc-navigation/worlds/${worldId}/tick`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({},),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { results?: unknown[] };
    expect(Array.isArray(body.results,),).toBe(true,);
  });

  test("rejects non-owner actor access with 403", async () => {
    const otherUserId = uid();
    const app = authedApp(otherUserId,);
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/npc-navigation/actors/${actorId}/state?worldId=${worldId}`,),
    );

    expect(res.status,).toBe(403,);
  });
});

describe("npc navigation move validation", () => {
  let db: Kysely<DB>;
  let userId: string;
  let worldId: string;
  let a: string;
  let b: string;
  let c: string;
  let detached: string;
  let gated: string;
  let foreign: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    userId = uid();
    await insertUsers(db, `mover-${userId}`, "Mover", {
      id: userId,
      role: "solo",
      status: "active",
      settings: "{}",
    } as never,);

    worldId = uid();
    await insertWorlds(db, userId, "Move World", { id: worldId, } as never,);
    const otherWorldId = uid();
    await insertWorlds(db, userId, "Other World", { id: otherWorldId, } as never,);

    a = await insertLocations(db, worldId, "A",);
    b = await insertLocations(db, worldId, "B",);
    c = await insertLocations(db, worldId, "C",);
    detached = await insertLocations(db, worldId, "Detached",);
    gated = await insertLocations(db, worldId, "Gated",);
    foreign = await insertLocations(db, otherWorldId, "Foreign",);

    await insertLocationEdges(db, worldId, a, b, { mode: "walk", },);
    await insertLocationEdges(db, worldId, a, gated, { mode: "walk", requires_discovery: 1, },);
    await db
      .updateTable("locations",)
      .set({ connections: JSON.stringify([c,],), },)
      .where("id", "=", a,)
      .execute();
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  /** NPC owned by the caller, standing at `locationId`. */
  async function makeNpc(locationId: string | null,): Promise<string> {
    const actorId = uid();
    await insertActors(db, "Move NPC", { id: actorId, owner_id: userId, } as never,);
    await insertNpcStates(db, actorId, worldId, { location_id: locationId, },);
    return actorId;
  }

  async function locationOf(actorId: string,): Promise<string | null> {
    const row = await db
      .selectFrom("npc_states",)
      .select("location_id",)
      .where("actor_id", "=", actorId,)
      .executeTakeFirstOrThrow();

    return row.location_id;
  }

  async function move(actorId: string, targetLocationId: string,): Promise<{ success: boolean; errors: string[] }> {
    const app = new Elysia({ name: "test-npc-nav-move", },)
      .derive({ as: "scoped", }, (_ctx,) => ({ userId, userRole: "user", }),)
      .use(npcNavigationRoutes({ database: db, config: {} as never, },),) as any;

    const res = await app.handle(
      new Request(`http://localhost/api/rpg/npc-navigation/actors/${actorId}/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ worldId, targetLocationId, },),
      },),
    );

    return (await res.json()) as { success: boolean; errors: string[] };
  }

  test("a destination in another world is refused", async () => {
    const actorId = await makeNpc(a,);
    const body = await move(actorId, foreign,);

    expect(body.success,).toBe(false,);
    expect(body.errors.join(" ",),).toContain("cross-world",);
    expect(await locationOf(actorId,),).toBe(a,);
  });

  test("a destination no edge reaches is refused", async () => {
    const actorId = await makeNpc(a,);
    const body = await move(actorId, detached,);

    expect(body.success,).toBe(false,);
    expect(body.errors.join(" ",),).toContain("not-found",);
    expect(await locationOf(actorId,),).toBe(a,);
  });

  test("an adjacent hop over a location edge moves the NPC", async () => {
    const actorId = await makeNpc(a,);
    const body = await move(actorId, b,);

    expect(body.success,).toBe(true,);
    expect(await locationOf(actorId,),).toBe(b,);
  });

  test("an adjacent hop over a stored connection moves the NPC", async () => {
    const actorId = await makeNpc(a,);
    const body = await move(actorId, c,);

    expect(body.success,).toBe(true,);
    expect(await locationOf(actorId,),).toBe(c,);
  });

  test("a discovery-gated edge is refused for an NPC", async () => {
    const actorId = await makeNpc(a,);
    const body = await move(actorId, gated,);

    expect(body.success,).toBe(false,);
    expect(body.errors.join(" ",),).toContain("not-yet-discovered",);
    expect(await locationOf(actorId,),).toBe(a,);
  });

  test("re-setting the current location stays idempotent", async () => {
    const actorId = await makeNpc(a,);
    const body = await move(actorId, a,);

    expect(body.success,).toBe(true,);
    expect(await locationOf(actorId,),).toBe(a,);
  });

  test("an unplaced NPC can still be placed", async () => {
    const actorId = await makeNpc(null,);
    const body = await move(actorId, detached,);

    expect(body.success,).toBe(true,);
    expect(await locationOf(actorId,),).toBe(detached,);
  });
});
