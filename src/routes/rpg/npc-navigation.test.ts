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
  insertWorldMembers,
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

  /** Elysia app deriving the acting caller as a regular user. */
  function appAs(actingUserId: string = userId, role = "user",): Elysia {
    return new Elysia({ name: "test-npc-nav-move", },)
      .derive({ as: "scoped", }, (_ctx,) => ({ userId: actingUserId, userRole: role, }),)
      .use(npcNavigationRoutes({ database: db, config: {} as never, },),) as any;
  }

  /** NPC owned by `ownerId`, standing at `locationId`. */
  async function makeNpc(locationId: string | null, ownerId: string = userId,): Promise<string> {
    const actorId = uid();
    await insertActors(db, "Move NPC", { id: actorId, owner_id: ownerId, } as never,);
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

  async function moveRequest(
    actorId: string,
    targetLocationId: string,
    actingUserId: string = userId,
  ): Promise<Response> {
    return appAs(actingUserId,).handle(
      new Request(`http://localhost/api/rpg/npc-navigation/actors/${actorId}/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ worldId, targetLocationId, },),
      },),
    );
  }

  async function move(actorId: string, targetLocationId: string,): Promise<{ success: boolean; errors: string[] }> {
    const res = await moveRequest(actorId, targetLocationId,);

    return (await res.json()) as { success: boolean; errors: string[] };
  }

  async function stateWrite(
    actorId: string,
    updates: Record<string, unknown>,
    actingUserId: string = userId,
    role = "user",
    world = worldId,
  ): Promise<Response> {
    return appAs(actingUserId, role,).handle(
      new Request(`http://localhost/api/rpg/npc-navigation/actors/${actorId}/state`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ worldId: world, updates, },),
      },),
    );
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

  test("a caller without world access cannot move an NPC", async () => {
    const outsiderId = uid();
    await insertUsers(db, `outsider-${outsiderId}`, "Outsider", {
      id: outsiderId,
      role: "user",
      status: "active",
      settings: "{}",
    } as never,);

    const actorId = await makeNpc(a, outsiderId,);
    const res = await moveRequest(actorId, b, outsiderId,);

    expect(res.status,).toBe(404,);
    expect(await locationOf(actorId,),).toBe(a,);
  });

  test("the world owner can move an NPC", async () => {
    const actorId = await makeNpc(a,);
    const res = await moveRequest(actorId, b, userId,);

    expect(res.status,).toBe(200,);
    expect(await locationOf(actorId,),).toBe(b,);
  });

  test("a state write to another world's location is rejected", async () => {
    const actorId = await makeNpc(a,);
    const res = await stateWrite(actorId, { currentLocationId: foreign, },);

    expect(res.status,).toBe(400,);
    expect(await locationOf(actorId,),).toBe(a,);
  });

  test("a state write to an unknown location is rejected", async () => {
    const actorId = await makeNpc(a,);
    const res = await stateWrite(actorId, { currentLocationId: uid(), },);

    expect(res.status,).toBe(404,);
    expect(await locationOf(actorId,),).toBe(a,);
  });

  test("a state write to a non-adjacent location is rejected", async () => {
    const actorId = await makeNpc(a,);
    const res = await stateWrite(actorId, { currentLocationId: detached, },);

    expect(res.status,).toBe(404,);
    expect(await locationOf(actorId,),).toBe(a,);
  });

  test("a state write that does not change location_id succeeds", async () => {
    const actorId = await makeNpc(a,);
    const res = await stateWrite(actorId, { currentLocationId: a, },);

    expect(res.status,).toBe(200,);
    expect(await locationOf(actorId,),).toBe(a,);
  });

  test("a state write places an unplaced NPC", async () => {
    const actorId = await makeNpc(null,);
    const res = await stateWrite(actorId, { currentLocationId: detached, },);

    expect(res.status,).toBe(200,);
    expect(await locationOf(actorId,),).toBe(detached,);
  });

  test("a state write cannot place an unplaced NPC in another world", async () => {
    const actorId = await makeNpc(null,);
    const res = await stateWrite(actorId, { currentLocationId: foreign, },);

    expect(res.status,).toBe(400,);
    expect(await locationOf(actorId,),).toBeNull();
  });

  test("a state write over an adjacent edge moves the NPC", async () => {
    const actorId = await makeNpc(a,);
    const res = await stateWrite(actorId, { currentLocationId: b, },);

    expect(res.status,).toBe(200,);
    expect(await locationOf(actorId,),).toBe(b,);
  });

  test("a world-owner state write bypasses the discovery latch", async () => {
    const actorId = await makeNpc(a,);
    const res = await stateWrite(actorId, { currentLocationId: gated, },);

    expect(res.status,).toBe(200,);
    expect(await locationOf(actorId,),).toBe(gated,);
  });

  test("a non-owner state write does not bypass a discovery-gated edge", async () => {
    const outsiderId = uid();
    await insertUsers(db, `state-outsider-${outsiderId}`, "Outsider", {
      id: outsiderId,
      role: "user",
      status: "active",
      settings: "{}",
    } as never,);

    const actorId = await makeNpc(a, outsiderId,);
    const res = await stateWrite(actorId, { currentLocationId: gated, }, outsiderId,);

    expect(res.status,).toBe(404,);
    expect(await locationOf(actorId,),).toBe(a,);
  });

  test("a state write is denied without world access and leaves the location unchanged", async () => {
    const outsiderId = uid();
    await insertUsers(db, `state-nonmember-${outsiderId}`, "Outsider", {
      id: outsiderId,
      role: "user",
      status: "active",
      settings: "{}",
    } as never,);

    const actorId = await makeNpc(a, outsiderId,);
    const res = await stateWrite(actorId, { currentLocationId: b, }, outsiderId,);

    expect(res.status,).toBe(404,);
    expect(await locationOf(actorId,),).toBe(a,);
  });

  test("the world owner can write NPC state", async () => {
    const actorId = await makeNpc(a,);
    const res = await stateWrite(actorId, { currentLocationId: b, }, userId,);

    expect(res.status,).toBe(200,);
    expect(await locationOf(actorId,),).toBe(b,);
  });

  test("a world member can write NPC state", async () => {
    const memberId = uid();
    await insertUsers(db, `state-member-${memberId}`, "Member", {
      id: memberId,
      role: "user",
      status: "active",
      settings: "{}",
    } as never,);

    await insertActors(db, "Member User Actor", { id: memberId, actor_type: "user", } as never,);
    await insertWorldMembers(db, worldId, memberId,);

    const actorId = await makeNpc(a, memberId,);
    const res = await stateWrite(actorId, { currentLocationId: b, }, memberId,);

    expect(res.status,).toBe(200,);
    expect(await locationOf(actorId,),).toBe(b,);
  });

  test("an admin can write NPC state in a world they do not own", async () => {
    const adminId = uid();
    await insertUsers(db, `state-admin-${adminId}`, "Admin", {
      id: adminId,
      role: "admin",
      status: "active",
      settings: "{}",
    } as never,);

    const actorId = await makeNpc(a,);
    const res = await stateWrite(actorId, { currentLocationId: b, }, adminId, "admin",);

    expect(res.status,).toBe(200,);
    expect(await locationOf(actorId,),).toBe(b,);
  });

  test("a state write to a missing world is denied", async () => {
    const actorId = await makeNpc(a,);
    const res = await stateWrite(actorId, { currentLocationId: b, }, userId, "user", uid(),);

    expect(res.status,).toBe(404,);
    expect(await locationOf(actorId,),).toBe(a,);
  });
});

describe("npc navigation pattern validation", () => {
  let db: Kysely<DB>;
  let userId: string;
  let worldId: string;
  let otherWorldId: string;
  let locationA: string;
  let locationB: string;
  let foreignLocation: string;
  let followTargetId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    userId = uid();
    await insertUsers(db, `pattern-${userId}`, "Pattern User", {
      id: userId,
      role: "solo",
      status: "active",
      settings: "{}",
    } as never,);

    worldId = uid();
    await insertWorlds(db, userId, "Pattern World", { id: worldId, } as never,);
    otherWorldId = uid();
    await insertWorlds(db, userId, "Foreign World", { id: otherWorldId, } as never,);
    locationA = await insertLocations(db, worldId, "A",);
    locationB = await insertLocations(db, worldId, "B",);
    foreignLocation = await insertLocations(db, otherWorldId, "Foreign",);
    followTargetId = uid();
    await insertActors(db, "Follow NPC", { id: followTargetId, owner_id: userId, } as never,);
    await insertNpcStates(db, followTargetId, worldId, { location_id: locationA, },);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  function appAs(actingUserId: string = userId,): Elysia {
    return new Elysia({ name: "test-npc-nav-pattern", },)
      .derive({ as: "scoped", }, (_ctx,) => ({ userId: actingUserId, userRole: "user", }),)
      .use(npcNavigationRoutes({ database: db, config: {} as never, },),) as any;
  }

  async function makeNpc(ownerId: string = userId,): Promise<string> {
    const npcId = uid();
    await insertActors(db, "Pattern NPC", { id: npcId, owner_id: ownerId, } as never,);
    await insertNpcStates(db, npcId, worldId, { location_id: null, },);
    return npcId;
  }

  async function patternRequest(
    actorId: string,
    config: Record<string, unknown>,
    actingUserId: string = userId,
  ): Promise<Response> {
    return appAs(actingUserId,).handle(
      new Request(`http://localhost/api/rpg/npc-navigation/actors/${actorId}/pattern`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ worldId, pattern: "patrol", config, },),
      },),
    );
  }

  async function schedule(actorId: string,): Promise<Record<string, unknown>> {
    const row = await db
      .selectFrom("npc_states",)
      .select("schedule",)
      .where("actor_id", "=", actorId,)
      .where("world_id", "=", worldId,)
      .executeTakeFirstOrThrow();

    return JSON.parse(row.schedule ?? "{}",) as Record<string, unknown>;
  }

  test("a caller without world access cannot set the pattern", async () => {
    const outsiderId = uid();
    await insertUsers(db, `pattern-outsider-${outsiderId}`, "Outsider", {
      id: outsiderId,
      role: "user",
      status: "active",
      settings: "{}",
    } as never,);

    const actorId = await makeNpc(outsiderId,);
    const res = await patternRequest(actorId, { patrolRoute: [locationA,], }, outsiderId,);

    expect(res.status,).toBe(404,);
    expect((await schedule(actorId,)).patrolRoute,).toBeUndefined();
  });

  test("a cross-world patrol waypoint is rejected", async () => {
    const actorId = await makeNpc();
    const res = await patternRequest(actorId, { patrolRoute: [locationA, foreignLocation,], },);

    expect(res.status,).toBe(400,);
    const body = (await res.json()) as { error?: string };
    expect(body.error,).toContain("config.patrolRoute",);
    expect((await schedule(actorId,)).patrolRoute,).toBeUndefined();
  });

  test("an unknown patrol waypoint is rejected", async () => {
    const actorId = await makeNpc();
    const res = await patternRequest(actorId, { patrolRoute: [uid(),], },);

    expect(res.status,).toBe(400,);
    expect((await schedule(actorId,)).patrolRoute,).toBeUndefined();
  });

  test("a cross-world follow target is rejected", async () => {
    const actorId = await makeNpc();
    const foreignActorId = uid();
    await insertActors(db, "Foreign NPC", { id: foreignActorId, owner_id: userId, } as never,);
    await insertNpcStates(db, foreignActorId, otherWorldId, { location_id: foreignLocation, },);
    const res = await patternRequest(actorId, { followTargetId: foreignActorId, },);

    expect(res.status,).toBe(400,);
    const body = (await res.json()) as { error?: string };
    expect(body.error,).toContain("config.followTargetId",);
    expect((await schedule(actorId,)).followTargetId,).toBeUndefined();
  });

  test("an NPC cannot follow itself", async () => {
    const actorId = await makeNpc();
    const res = await patternRequest(actorId, { followTargetId: actorId, },);

    expect(res.status,).toBe(400,);
    expect((await schedule(actorId,)).followTargetId,).toBeUndefined();
  });

  test("a valid pattern persists", async () => {
    const actorId = await makeNpc();
    const res = await patternRequest(actorId, {
      patrolRoute: [locationA, locationB,],
      followTargetId,
      speed: 4,
    },);

    expect(res.status,).toBe(200,);
    const stored = await schedule(actorId,);
    expect(stored.patrolRoute,).toEqual([locationA, locationB,],);
    expect(stored.followTargetId,).toBe(followTargetId,);
    expect(stored.movementPattern,).toBe("patrol",);
    expect(stored.speed,).toBe(4,);
  });
});
