/**
 * World & Location Traits Routes tests.
 *
 * Mounts the world & location trait routes behind a stub auth middleware and
 * exercises world/location trait CRUD + aggregate over a real test DB.
 * Verifies actor-ownership gating (403 for non-owners).
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { WorldLocationTraitsService, } from "../../rpg/world-location-traits";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertLocations, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { worldLocationTraitsRoutes, } from "./world-location-traits";

const mockDb = {} as any;

describe("worldLocationTraitsRoutes", () => {
  test("exports function", () => {
    expect(typeof worldLocationTraitsRoutes,).toBe("function",);
  });

  test("returns Elysia plugin", () => {
    const plugin = worldLocationTraitsRoutes({ database: mockDb, config: {} as never, },);
    expect(plugin,).toBeDefined();
  });
});

describe("world & location traits (auth-gated)", () => {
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
      "Traitsmith",
      { id: userId, role: "solo", status: "active", settings: "{}", } as never,
    );

    worldId = uid();
    await insertWorlds(db, userId, "Trait World", { id: worldId, } as never,);
    actorId = uid();
    await insertActors(db, "Trait Actor", { id: actorId, owner_id: userId, } as never,);
    locationId = uid();
    await insertLocations(db, worldId, "Trait Location", { id: locationId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  /**
   * @param actingUserId
   */
  function authedApp(actingUserId: string = userId,): Elysia {
    return new Elysia({ name: "test-traits-auth", },)
      .derive({ as: "scoped", }, (_ctx,) => ({ userId: actingUserId, userRole: "user", }),)
      .use(worldLocationTraitsRoutes({ database: db, config: {} as never, },),) as any;
  }

  /**
   * @param res
   */
  async function json(res: Response,): Promise<unknown> {
    return res.json() as unknown;
  }

  /**
   * @param body
   */
  function readId(body: unknown,): string {
    if (typeof body === "object" && body !== null && "id" in body && typeof body.id === "string") {
      return body.id;
    }

    throw new Error("response missing string id",);
  }

  test("create world trait", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/worlds/${worldId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          actor_id: actorId,
          world_id: worldId,
          trait_category: "magical",
          trait_name: "Mana-Rich",
          trait_value: "high",
        },),
      },),
    );

    expect(res.status,).toBe(201,);
    expect(readId(await json(res,),),).toBeString();
  });

  test("list world traits", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/worlds/${worldId}?actorId=${actorId}`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { traits?: unknown[] };
    expect(Array.isArray(body.traits,),).toBe(true,);
    expect(body.traits!.length,).toBeGreaterThanOrEqual(1,);
  });

  test("create and update location trait", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/locations/${locationId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          actor_id: actorId,
          location_id: locationId,
          trait_name: "Haunted",
          trait_value: "true",
        },),
      },),
    );

    expect(res.status,).toBe(201,);
    const id = readId(await json(res,),);

    const upRes = await app.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/location/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ bonus: 5, },),
      },),
    );

    expect(upRes.status,).toBe(200,);
  });

  test("list location traits", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/locations/${locationId}?actorId=${actorId}`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { traits?: unknown[] };
    expect(Array.isArray(body.traits,),).toBe(true,);
    expect(body.traits!.length,).toBeGreaterThanOrEqual(1,);
  });

  test("get all traits for actor", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/actors/${actorId}`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { worldTraits?: unknown[]; locationTraits?: unknown[] };
    expect(Array.isArray(body.worldTraits,),).toBe(true,);
    expect(Array.isArray(body.locationTraits,),).toBe(true,);
  });

  test("rejects non-owner actor access with 403", async () => {
    const otherUserId = uid();
    const app = authedApp(otherUserId,);
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/worlds/${worldId}?actorId=${actorId}`,),
    );

    expect(res.status,).toBe(403,);
  });

  test("rejects attaching traits to an inaccessible world or location", async () => {
    const strangerId = uid();
    await insertUsers(
      db,
      `user-${strangerId}`,
      "Stranger",
      { id: strangerId, role: "user", status: "active", settings: "{}", } as never,
    );

    const strangerActorId = uid();
    await insertActors(db, "Stranger Actor", { id: strangerActorId, owner_id: strangerId, } as never,);
    const stranger = authedApp(strangerId,);
    const headers = { "Content-Type": "application/json", };

    const worldRes = await stranger.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/worlds/${worldId}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          actor_id: strangerActorId,
          world_id: worldId,
          trait_category: "magical",
          trait_name: "Intruder World Trait",
          trait_value: "bad",
        },),
      },),
    );

    expect(worldRes.status,).toBe(403,);

    const locationRes = await stranger.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/locations/${locationId}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          actor_id: strangerActorId,
          location_id: locationId,
          trait_name: "Intruder Location Trait",
          trait_value: "bad",
        },),
      },),
    );

    expect(locationRes.status,).toBe(403,);

    const listWorldRes = await stranger.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/worlds/${worldId}?actorId=${strangerActorId}`,),
    );

    expect(listWorldRes.status,).toBe(403,);

    const listLocationRes = await stranger.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/locations/${locationId}?actorId=${strangerActorId}`,),
    );

    expect(listLocationRes.status,).toBe(403,);

    const worldRows = await db
      .selectFrom("character_world_traits",)
      .select("id",)
      .where("actor_id", "=", strangerActorId,)
      .execute();

    expect(worldRows.length,).toBe(0,);
    const locationRows = await db
      .selectFrom("character_location_traits",)
      .select("id",)
      .where("actor_id", "=", strangerActorId,)
      .execute();

    expect(locationRows.length,).toBe(0,);
  });

  test("rejects body ids that disagree with path ids", async () => {
    const app = authedApp();
    const headers = { "Content-Type": "application/json", };
    const otherWorldId = uid();
    const otherLocationId = uid();

    const worldRes = await app.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/worlds/${worldId}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          actor_id: actorId,
          world_id: otherWorldId,
          trait_category: "magical",
          trait_name: "Mismatched World Trait",
          trait_value: "bad",
        },),
      },),
    );

    expect(worldRes.status,).toBe(400,);

    const locationRes = await app.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/locations/${locationId}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          actor_id: actorId,
          location_id: otherLocationId,
          trait_name: "Mismatched Location Trait",
          trait_value: "bad",
        },),
      },),
    );

    expect(locationRes.status,).toBe(400,);

    const worldRows = await db
      .selectFrom("character_world_traits",)
      .select("id",)
      .where("trait_name", "=", "Mismatched World Trait",)
      .execute();

    expect(worldRows.length,).toBe(0,);
    const locationRows = await db
      .selectFrom("character_location_traits",)
      .select("id",)
      .where("trait_name", "=", "Mismatched Location Trait",)
      .execute();

    expect(locationRows.length,).toBe(0,);
  });

  test("rejects cross-user updates and deletes of by-id traits", async () => {
    const svc = new WorldLocationTraitsService(db,);
    const worldTrait = await svc.createWorldTrait({
      actor_id: actorId,
      world_id: worldId,
      trait_category: "magical",
      trait_name: "Owner-Only World Trait",
      trait_value: "original",
    },);

    const locationTrait = await svc.createLocationTrait({
      actor_id: actorId,
      location_id: locationId,
      trait_name: "Owner-Only Location Trait",
      trait_value: "original",
    },);

    const other = authedApp(uid(),);
    const jsonHeaders = { "Content-Type": "application/json", };
    const denials = await Promise.all([
      other.handle(
        new Request(`http://localhost/api/rpg/world-location-traits/world/${worldTrait.id}`, {
          method: "PUT",
          headers: jsonHeaders,
          body: JSON.stringify({ trait_value: "tampered", },),
        },),
      ),
      other.handle(
        new Request(`http://localhost/api/rpg/world-location-traits/world/${worldTrait.id}`, {
          method: "DELETE",
        },),
      ),
      other.handle(
        new Request(`http://localhost/api/rpg/world-location-traits/location/${locationTrait.id}`, {
          method: "PUT",
          headers: jsonHeaders,
          body: JSON.stringify({ bonus: 999, },),
        },),
      ),
      other.handle(
        new Request(`http://localhost/api/rpg/world-location-traits/location/${locationTrait.id}`, {
          method: "DELETE",
        },),
      ),
    ],);

    for (const res of denials) {
      expect(res.status,).toBe(403,);
    }

    const worldRow = await db
      .selectFrom("character_world_traits",)
      .select("trait_value",)
      .where("id", "=", worldTrait.id,)
      .executeTakeFirst();

    expect(worldRow?.trait_value,).toBe("original",);
    const locationRow = await db
      .selectFrom("character_location_traits",)
      .select(["trait_value", "bonus",],)
      .where("id", "=", locationTrait.id,)
      .executeTakeFirst();

    expect(locationRow?.trait_value,).toBe("original",);
    expect(locationRow?.bonus,).toBe(0,);
  });

  test("by-id PUT/DELETE deny an actor owner who is not the world owner", async () => {
    const actorOwnerId = uid();
    await insertUsers(
      db,
      `user-${actorOwnerId}`,
      "Actor Owner",
      { id: actorOwnerId, role: "user", status: "active", settings: "{}", } as never,
    );

    const foreignActorId = uid();
    await insertActors(db, "Foreign World Actor", { id: foreignActorId, owner_id: actorOwnerId, } as never,);

    const svc = new WorldLocationTraitsService(db,);
    const worldTrait = await svc.createWorldTrait({
      actor_id: foreignActorId,
      world_id: worldId,
      trait_category: "magical",
      trait_name: "Foreign-Owner World Trait",
      trait_value: "original",
    },);

    const locationTrait = await svc.createLocationTrait({
      actor_id: foreignActorId,
      location_id: locationId,
      trait_name: "Foreign-Owner Location Trait",
      trait_value: "original",
    },);

    const actorOwner = authedApp(actorOwnerId,);
    const jsonHeaders = { "Content-Type": "application/json", };
    const denials = await Promise.all([
      actorOwner.handle(
        new Request(`http://localhost/api/rpg/world-location-traits/world/${worldTrait.id}`, {
          method: "PUT",
          headers: jsonHeaders,
          body: JSON.stringify({ trait_value: "tampered", },),
        },),
      ),
      actorOwner.handle(
        new Request(`http://localhost/api/rpg/world-location-traits/world/${worldTrait.id}`, {
          method: "DELETE",
        },),
      ),
      actorOwner.handle(
        new Request(`http://localhost/api/rpg/world-location-traits/location/${locationTrait.id}`, {
          method: "PUT",
          headers: jsonHeaders,
          body: JSON.stringify({ bonus: 999, },),
        },),
      ),
      actorOwner.handle(
        new Request(`http://localhost/api/rpg/world-location-traits/location/${locationTrait.id}`, {
          method: "DELETE",
        },),
      ),
    ],);

    for (const res of denials) { expect(res.status,).toBe(403,); }

    const worldRow = await db.selectFrom("character_world_traits",).select("trait_value",)
      .where("id", "=", worldTrait.id,).executeTakeFirst();

    expect(worldRow?.trait_value,).toBe("original",);
    const locationRow = await db.selectFrom("character_location_traits",).select("bonus",)
      .where("id", "=", locationTrait.id,).executeTakeFirst();

    expect(locationRow?.bonus,).toBe(0,);
  });
});

describe("trait routes — service failure surfaces generic 500", () => {
  test("delete failure → 500 without leaking internals", async () => {
    const app = new Elysia({ name: "test-traits-broken", },)
      .derive(() => ({ userId: uid(), }))
      .use(worldLocationTraitsRoutes({ database: {} as never, config: {} as never, },),) as unknown as Elysia;

    const res = await app.handle(
      new Request(`http://localhost/api/rpg/world-location-traits/world/${uid()}`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(500,);
  });
});
