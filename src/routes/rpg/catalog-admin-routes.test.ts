// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for the catalog admin force spawn/cull endpoints over a real
 * test DB: 401 unauthenticated, 403 without `admin.system`, 404 unknown
 * entry / foreign location, 422 for invalid bodies (count bounds, blank
 * reason) and 200 happy paths for both directions.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertBestiaryEntries,
  insertLocationPopulation,
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { catalogAdminRoutes, } from "./catalog-admin-routes";

let db: Kysely<DB>;
let sqlite: Database;
let userId: string;
let worldId: string;
let otherWorldId: string;
let locationId: string;

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, sqlite, } = await createTestDb());
  userId = uid();
  await insertUsers(db, `user-${userId}`, "Admin", {
    id: userId,
    role: "solo",
    status: "active",
    settings: "{}",
  } as never,);

  worldId = uid();
  await insertWorlds(db, userId, "Force World", { id: worldId, } as never,);
  otherWorldId = uid();
  await insertWorlds(db, userId, "Other World", { id: otherWorldId, } as never,);
  locationId = uid();
  await insertLocations(db, worldId, "Cavern", { id: locationId, } as never,);
},);

afterAll(() => sqlite.close());

/**
 * @param actingUserId
 * @param role
 */
function app(actingUserId: string = userId, role: string = "solo",): Elysia {
  return new Elysia({ name: "test-catalog-admin", },)
    .derive({ as: "scoped", }, () => ({ userId: actingUserId, userRole: role, }),)
    .use(catalogAdminRoutes({ database: db, config: {} as never, },),) as unknown as Elysia;
}

/**
 * @param path
 * @param body
 */
function post(path: string, body?: unknown,): Promise<Response> {
  return app().handle(
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

describe("authentication and authorization", () => {
  test("401 unauthenticated", async () => {
    const anon = new Elysia({ name: "test-catalog-admin-anon", },)
      .use(catalogAdminRoutes({ database: db, config: {} as never, },),) as unknown as Elysia;

    const res = await anon.handle(
      new Request(
        `http://localhost/api/admin/bestiary-catalog/x/force-spawn`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ locationId, count: 1, reason: "x", },),
        },
      ),
    );

    expect(res.status,).toBe(401,);
  });

  test("401 unauthenticated force-cull", async () => {
    const anon = new Elysia({ name: "test-catalog-admin-anon-cull", },)
      .use(catalogAdminRoutes({ database: db, config: {} as never, },),) as unknown as Elysia;

    const res = await anon.handle(
      new Request(
        `http://localhost/api/admin/bestiary-catalog/x/force-cull`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ locationId, count: 1, reason: "x", },),
        },
      ),
    );

    expect(res.status,).toBe(401,);
  });

  test("403 for a plain user", async () => {
    const stranger = uid();
    await insertUsers(db, `user-${stranger}`, "Stranger", {
      id: stranger,
      role: "user",
      status: "active",
      settings: "{}",
    } as never,);

    const plain = app(stranger, "user",);
    const body = { locationId, count: 1, reason: "x", };
    expect(
      (await plain.handle(
        new Request(
          `http://localhost/api/admin/bestiary-catalog/x/force-spawn`,
          { method: "POST", headers: { "Content-Type": "application/json", }, body: JSON.stringify(body,), },
        ),
      )).status,
    ).toBe(403,);

    expect(
      (await plain.handle(
        new Request(
          `http://localhost/api/admin/bestiary-catalog/x/force-cull`,
          { method: "POST", headers: { "Content-Type": "application/json", }, body: JSON.stringify(body,), },
        ),
      )).status,
    ).toBe(403,);
  });
});

describe("not found", () => {
  test("404 unknown entry", async () => {
    const res = await post(`/api/admin/bestiary-catalog/no-such-entry/force-spawn`, {
      locationId,
      count: 1,
      reason: "x",
    },);

    expect(res.status,).toBe(404,);
  });

  test("404 foreign location", async () => {
    const entryId = await insertBestiaryEntries(db, worldId, "monster", "Foreign Loc Wolf",);
    const foreign = uid();
    await insertLocations(db, otherWorldId, "Foreign Cave", { id: foreign, } as never,);
    const res = await post(`/api/admin/bestiary-catalog/${entryId}/force-spawn`, {
      locationId: foreign,
      count: 1,
      reason: "x",
    },);

    expect(res.status,).toBe(404,);
  });
});

describe("validation", () => {
  test("422 for count 0, negative, over max, and blank reason", async () => {
    const entryId = await insertBestiaryEntries(db, worldId, "monster", "Valid Wolf",);
    const url = `/api/admin/bestiary-catalog/${entryId}/force-cull`;

    for (const count of [0, -2, 101,]) {
      const res = await post(url, { locationId, count, reason: "x", },);
      expect(res.status, `count ${count}`,).toBe(422,);
    }

    const blank = await post(url, { locationId, count: 1, reason: "   ", },);
    expect(blank.status,).toBe(422,);
  });
});

describe("happy paths", () => {
  test("200 force-spawn creates and increments population", async () => {
    const entryId = await insertBestiaryEntries(db, worldId, "monster", "Happy Wolf",);
    const first = await post(`/api/admin/bestiary-catalog/${entryId}/force-spawn`, {
      locationId,
      count: 3,
      reason: "quest start",
    },);

    expect(first.status,).toBe(200,);
    expect((await first.json()) as Record<string, unknown>,).toMatchObject({
      entryId,
      locationId,
      before: 0,
      after: 3,
      capped: false,
    },);

    const second = await post(`/api/admin/bestiary-catalog/${entryId}/force-spawn`, {
      locationId,
      count: 2,
      reason: "quest again",
    },);

    expect((await second.json()) as Record<string, unknown>,).toMatchObject({
      entryId,
      locationId,
      before: 3,
      after: 5,
      capped: false,
    },);

    const row = await db.selectFrom("location_population",).selectAll()
      .where("location_id", "=", locationId,)
      .where("species_id", "=", entryId,)
      .executeTakeFirst();

    expect(row?.count,).toBe(5,);
    expect(row?.generation,).toBe(2,);
  });

  test("200 force-cull decrements and floors", async () => {
    const entryId = await insertBestiaryEntries(db, worldId, "fauna", "Happy Deer",);
    await insertLocationPopulation(db, locationId, entryId, { count: 4, generation: 1, },);

    const res = await post(`/api/admin/bestiary-catalog/${entryId}/force-cull`, {
      locationId,
      count: 4,
      reason: "complaint",
    },);

    expect(res.status,).toBe(200,);
    expect((await res.json()) as Record<string, unknown>,).toMatchObject({
      entryId,
      locationId,
      before: 4,
      after: 0,
      capped: false,
    },);

    const row = await db.selectFrom("location_population",).selectAll()
      .where("location_id", "=", locationId,)
      .where("species_id", "=", entryId,)
      .executeTakeFirst();

    expect(row?.count,).toBe(0,);
    expect(row?.generation,).toBe(1,);
    expect(row?.last_death_tick,).not.toBeNull();
  });
});
