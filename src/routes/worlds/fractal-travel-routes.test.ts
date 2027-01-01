// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/worlds/fractal-travel-routes.test.ts — the travel-route
// endpoints: listing, detail, creation, stops, and transport attachment.
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { TravelRouteService, } from "../../locations";
import { createLogger, } from "../../logger";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertLocations,
  insertTravelRoutes,
  insertTravelRouteStops,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { fractalLocationsRoutes, } from "./fractal-locations-routes";
import { fractalTravelRoutes, } from "./fractal-travel-routes";
import type { HandleOpts, } from "./types";

describe("fractalTravelRoutes", () => {
  let db: Kysely<DB>;
  let fixture: Awaited<ReturnType<typeof createTestDb>>;
  let ownerId: string;
  let worldId: string;
  let routeId: string;
  let portId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    fixture = await createTestDb();
    db = fixture.db;

    ownerId = uid();
    await db
      .insertInto("users",)
      .values({
        id: ownerId,
        username: `user-${ownerId}`,
        display_name: "Owner",
        role: "solo",
        status: "active",
        settings: "{}",
      },)
      .execute();

    worldId = uid();
    await insertWorlds(db, ownerId, "Travel World", { id: worldId, } as never,);

    portId = await insertLocations(db, worldId, "Port A",);

    routeId = await insertTravelRoutes(db, worldId, "Ferry Loop", "sea",);
    await insertTravelRouteStops(db, routeId, portId, 0,);
  },);

  // The file-scoped fixture is released here instead of being left to
  // process exit: `afterAll` runs even when a test fails, so a failing test
  // cannot leak the handle into the rest of the suite.
  afterAll(async () => {
    await destroyTestDb(fixture,);
  },);

  /**
   * @param userId - Authenticated user id, or null for an anonymous caller.
   * @param userRole - Role the caller acts with.
   */
  function appWithAuth(userId: string | null, userRole: string | null,) {
    return new Elysia({ name: "test-worlds-travel-routes", },)
      .derive(() => ({ userId, userRole, }))
      .use(fractalTravelRoutes({ database: db, config: {} as Config, } as HandleOpts,),);
  }

  test("lists the travel routes of a world", async () => {
    const app = appWithAuth(ownerId, "solo",);
    const res = await app.handle(new Request(`http://localhost/api/worlds/${worldId}/travel-routes`,),);

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { data: { id: string }[] };
    expect(body.data.some((route,) => route.id === routeId),).toBe(true,);
  });

  test("returns one route with its stops", async () => {
    const app = appWithAuth(ownerId, "solo",);
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/travel-routes/${routeId}`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { data: { id: string; stops: unknown[] } };
    expect(body.data.id,).toBe(routeId,);
    expect(body.data.stops.length,).toBeGreaterThan(0,);
  });

  test("creates a route, adds a stop to it and removes that stop again", async () => {
    const app = appWithAuth(ownerId, "solo",);
    const created = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/travel-routes`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "Road North", kind: "road", waypoints: [portId,], },),
      },),
    );

    expect(created.status,).toBe(201,);
    const { id: newRouteId, } = (await created.json()) as { id: string };

    const stop = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/travel-routes/${newRouteId}/stops`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ locationId: portId, stopOrder: 0, },),
      },),
    );

    expect(stop.status,).toBe(201,);
    const { id: stopId, } = (await stop.json()) as { id: string };

    const removed = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/travel-routes/${newRouteId}/stops/${stopId}`, {
        method: "DELETE",
      },),
    );

    expect(removed.status,).toBe(204,);
  });

  test("attaches a transport to a route and detaches it again", async () => {
    const app = appWithAuth(ownerId, "solo",);
    // Own route and transport: the shared fixtures stay read-only, so this
    // test's attach/detach cannot leak state into any other test.
    const [ownRouteId, ownTransportId,] = await Promise.all([
      insertTravelRoutes(db, worldId, "Attach Loop", "sea",),
      insertLocations(db, worldId, "Own Ferry", {
        kind: "transport",
        mobility_mode: "free",
      },),
    ],);

    await insertTravelRouteStops(db, ownRouteId, portId, 0,);

    const attached = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/travel-routes/${ownRouteId}/attach/${ownTransportId}`, {
        method: "POST",
      },),
    );

    expect(attached.status,).toBe(200,);

    const detached = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/travel-routes/${ownRouteId}/attach/${ownTransportId}`, {
        method: "DELETE",
      },),
    );

    expect(detached.status,).toBe(204,);
  });

  test("a stop delete for a route outside the world is refused", async () => {
    const app = appWithAuth(ownerId, "solo",);
    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/travel-routes/${uid()}/stops/${uid()}`, {
        method: "DELETE",
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("cross-world route mutations are refused and leave victim rows untouched", async () => {
    const app = appWithAuth(ownerId, "solo",);
    const victimWorldId = await insertWorlds(db, ownerId, "Victim World", { id: uid(), } as never,);
    const victimRouteId = await insertTravelRoutes(db, victimWorldId, "Victim Route", "sea",);
    const victimLocId = await insertLocations(db, victimWorldId, "Victim Port",);
    const victimTransportId = await insertLocations(db, victimWorldId, "Victim Ferry", {
      kind: "transport",
      mobility_mode: "free",
    },);

    const stopRes = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/travel-routes/${victimRouteId}/stops`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ locationId: victimLocId, stopOrder: 0, },),
      },),
    );

    expect(stopRes.status,).toBe(404,);
    const stops = await db.selectFrom("travel_route_stops",).select("id",).where("route_id", "=", victimRouteId,)
      .execute();

    expect(stops.length,).toBe(0,);

    const attachRes = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/travel-routes/${victimRouteId}/attach/${victimTransportId}`, {
        method: "POST",
      },),
    );

    expect(attachRes.status,).toBe(404,);

    await db.updateTable("locations",).set({ current_route_id: victimRouteId, } as never,).where(
      "id",
      "=",
      victimTransportId,
    ).execute();

    const detachRes = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/travel-routes/${victimRouteId}/attach/${victimTransportId}`, {
        method: "DELETE",
      },),
    );

    expect(detachRes.status,).toBe(404,);
    let loc = await db.selectFrom("locations",).select("current_route_id",).where("id", "=", victimTransportId,)
      .executeTakeFirst();

    expect(loc?.current_route_id,).toBe(victimRouteId,);

    const svc = new TravelRouteService(db,);
    await svc.detachTransport(victimTransportId, "some-other-route",);
    loc = await db.selectFrom("locations",).select("current_route_id",).where("id", "=", victimTransportId,)
      .executeTakeFirst();

    expect(loc?.current_route_id,).toBe(victimRouteId,);
    await svc.detachTransport(victimTransportId, victimRouteId,);
    loc = await db.selectFrom("locations",).select("current_route_id",).where("id", "=", victimTransportId,)
      .executeTakeFirst();

    expect(loc?.current_route_id ?? null,).toBeNull();
  });

  test("an anonymous caller cannot list the routes of a private world", async () => {
    const app = appWithAuth(null, null,);
    const res = await app.handle(new Request(`http://localhost/api/worlds/${worldId}/travel-routes`,),);

    expect([401, 404,],).toContain(res.status,);
  });

  test("A2: domain lookups map to curated statuses and DB faults to static 500", async () => {
    const app = appWithAuth(ownerId, "solo",);
    const missingLocationId = uid();

    const stopRes = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/travel-routes/${routeId}/stops`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ locationId: missingLocationId, stopOrder: 1, },),
      },),
    );

    expect(stopRes.status,).toBe(404,);
    const stopText = await stopRes.text();
    expect(stopText,).not.toContain(missingLocationId,);
    expect((JSON.parse(stopText,) as { error?: string }).error,).toBe("Location not found",);

    const attachRes = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/travel-routes/${routeId}/attach/${missingLocationId}`, {
        method: "POST",
      },),
    );

    expect(attachRes.status,).toBe(404,);

    const actorId = await insertActors(db, "Position Actor", { user_id: ownerId, owner_id: ownerId, },);
    const locationsApp = new Elysia({ name: "test-a2-position-errors", },)
      .derive(() => ({ userId: ownerId, userRole: "solo", }))
      .use(fractalLocationsRoutes({ database: db, config: {} as Config, } as HandleOpts,),);

    fixture.sqlite.run(
      "CREATE TRIGGER a2_fail_travel_route_insert BEFORE INSERT ON travel_routes BEGIN SELECT RAISE(ABORT, 'driver-internal-token'); END",
    );

    fixture.sqlite.run(
      "CREATE TRIGGER a2_fail_actor_position BEFORE INSERT ON actor_locations BEGIN SELECT RAISE(ABORT, 'driver-internal-token'); END",
    );

    try {
      const routeRes = await app.handle(
        new Request(`http://localhost/api/worlds/${worldId}/travel-routes`, {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify({ name: "Broken Route", kind: "road", },),
        },),
      );

      expect(routeRes.status,).toBe(500,);
      const routeText = await routeRes.text();
      expect(routeText,).not.toContain("driver-internal-token",);
      expect(routeText,).not.toContain("SQLITE",);
      expect((JSON.parse(routeText,) as { error?: string }).error,).toBe("Internal server error",);

      const positionRes = await locationsApp.handle(
        new Request(`http://localhost/api/actors/${actorId}/position`, {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify({ physicalLocationId: portId, spatialLocationId: portId, },),
        },),
      );

      expect(positionRes.status,).toBe(500,);
      const positionText = await positionRes.text();
      expect(positionText,).not.toContain("driver-internal-token",);
      expect((JSON.parse(positionText,) as { error?: string }).error,).toBe("Internal server error",);
    } finally {
      fixture.sqlite.run("DROP TRIGGER IF EXISTS a2_fail_travel_route_insert",);
      fixture.sqlite.run("DROP TRIGGER IF EXISTS a2_fail_actor_position",);
    }
  });
});
