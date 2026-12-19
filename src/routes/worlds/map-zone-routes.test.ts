// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/routes/worlds/map-zone-routes.test.ts — the zone writer round trip.
 *
 * The owner gate only sees :worldId, so PUT/DELETE must re-check that the
 * addressed zone belongs to that world, and the anchor must reject a location
 * from a different world. Both checks are exercised through the real routes.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { createMap, } from "../../worlds/maps";
import { mapZoneRoutes, } from "./map-zone-routes";

const W1 = "w1";
const W2 = "w2";
const OWNER = "user-owner";
const STRANGER = "user-stranger";
const RECT = { name: "Vale", x: 10, y: 20, width: 5, height: 4, };

let db: Kysely<DB>;
let mapId: string;
let foreignMapId: string;
let locationW1: string;
let locationW2: string;

/** Mount the real zone routes behind a session identity, as the app wires them. */
function appFor(userId: string,): Elysia {
  return new Elysia()
    .derive({ as: "scoped", }, () => ({ userId, userRole: "user", }),)
    .use(mapZoneRoutes({ database: db, config: {} as Config, },),) as unknown as Elysia;
}

/** Send a request to the zone routes as `userId`. */
function call(
  userId: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: Record<string, unknown>,
): Promise<Response> {
  return appFor(userId,).handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: body ? { "content-type": "application/json", } : undefined,
      body: body ? JSON.stringify(body,) : undefined,
    },),
  );
}

beforeEach(async () => {
  ({ db, } = await createTestDb());
  await insertUsers(db, "Owner", "Owner", { id: OWNER, },);
  await insertUsers(db, "Stranger", "Stranger", { id: STRANGER, },);
  await insertWorlds(db, OWNER, "World One", { id: W1, },);
  await insertWorlds(db, OWNER, "World Two", { id: W2, },);
  mapId = (await createMap(db, W1, { name: "Overworld", width: 100, height: 100, },)).id;
  foreignMapId = (await createMap(db, W2, { name: "Elsewhere", width: 100, height: 100, },)).id;
  locationW1 = await insertLocations(db, W1, "Vale Town",);
  locationW2 = await insertLocations(db, W2, "Foreign Town",);
},);

afterEach(async () => {
  await db.destroy();
},);

/** Create one zone in w1 and return its id. */
async function seedZoneId(): Promise<string> {
  const res = await call(OWNER, "POST", `/api/worlds/${W1}/maps/${mapId}/zones`, RECT,);
  expect(res.status,).toBe(201,);
  return (await res.json() as { id: string }).id;
}

describe("zone writer round trip", () => {
  test("create → update → anchor → delete", async () => {
    const id = await seedZoneId();

    const updated = await call(OWNER, "PUT", `/api/worlds/${W1}/maps/${mapId}/zones/${id}`, {
      ...RECT,
      name: "Renamed Vale",
      zoneId: id,
      locationId: locationW1,
    },);

    expect(updated.status,).toBe(200,);
    expect((await updated.json() as { name: string }).name,).toBe("Renamed Vale",);

    const anchored = await call(
      OWNER,
      "POST",
      `/api/worlds/${W1}/maps/${mapId}/zones/${id}/anchor`,
      { locationId: locationW1, },
    );

    expect(anchored.status,).toBe(200,);
    expect((await anchored.json() as { locationId: string }).locationId,).toBe(locationW1,);

    const removed = await call(OWNER, "DELETE", `/api/worlds/${W1}/maps/${mapId}/zones/${id}`,);
    expect(removed.status,).toBe(204,);

    const listed = await call(OWNER, "GET", `/api/worlds/${W1}/maps/${mapId}/zones`,);
    expect(listed.status,).toBe(200,);
    expect((await listed.json() as { data: unknown[] }).data,).toEqual([],);
  });

  test("PUT and DELETE reject a zone belonging to another world", async () => {
    const created = await call(
      OWNER,
      "POST",
      `/api/worlds/${W2}/maps/${foreignMapId}/zones`,
      RECT,
    );

    const { id, } = await created.json() as { id: string };

    const updated = await call(OWNER, "PUT", `/api/worlds/${W1}/maps/${mapId}/zones/${id}`, RECT,);
    expect(updated.status,).toBe(404,);

    const removed = await call(OWNER, "DELETE", `/api/worlds/${W1}/maps/${mapId}/zones/${id}`,);
    expect(removed.status,).toBe(404,);
  });

  test("PUT and anchor reject a location from another world", async () => {
    const id = await seedZoneId();

    const updated = await call(OWNER, "PUT", `/api/worlds/${W1}/maps/${mapId}/zones/${id}`, {
      ...RECT,
      locationId: locationW2,
    },);

    expect(updated.status,).toBe(400,);

    const anchored = await call(
      OWNER,
      "POST",
      `/api/worlds/${W1}/maps/${mapId}/zones/${id}/anchor`,
      { locationId: locationW2, },
    );

    expect(anchored.status,).toBe(400,);
  });

  test("a non-owner cannot update or delete a zone", async () => {
    const id = await seedZoneId();

    const updated = await call(STRANGER, "PUT", `/api/worlds/${W1}/maps/${mapId}/zones/${id}`, RECT,);
    expect(updated.status,).toBe(403,);

    const removed = await call(STRANGER, "DELETE", `/api/worlds/${W1}/maps/${mapId}/zones/${id}`,);
    expect(removed.status,).toBe(403,);
  });
});
