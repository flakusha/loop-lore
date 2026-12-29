// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for the bestiary catalog CRUD + population endpoints over a
 * real test DB. Reads are any authenticated user; writes are world-owner
 * gated via requireWorldOwner. Malformed bodies never reach the handlers:
 * Elysia schema validation rejects them with 422 (matching bestiary.test.ts).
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
import { catalogRoutes, } from "./catalog-routes";
import {
  behaviourBody,
  bestiaryCategorySchema,
  catalogEntryBody,
  catalogEntryParams,
  catalogEntryPatchBody,
  catalogLocationParams,
  catalogWorldParams,
} from "./catalog-schemas";

let db: Kysely<DB>;
let sqlite: Database;
let userId: string;
let worldId: string;
let otherWorldId: string;
let locationId: string;

const behaviour = {
  aggressiveness: 0.5,
  intellect: 0.2,
  friendliness: 0.1,
  diet: "carnivore",
  schedule: "nocturnal",
  territorial: true,
  pack: 3,
};

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, sqlite, } = await createTestDb());
  userId = uid();
  await insertUsers(db, `user-${userId}`, "Catalog Owner", {
    id: userId,
    role: "solo",
    status: "active",
    settings: "{}",
  } as never,);

  worldId = uid();
  await insertWorlds(db, userId, "Catalog World", { id: worldId, } as never,);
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
function authedApp(actingUserId: string = userId, role: string = "user",): Elysia {
  return new Elysia({ name: "test-catalog", },)
    .derive({ as: "scoped", }, () => ({ userId: actingUserId, userRole: role, }),)
    .use(catalogRoutes({ database: db, config: {} as never, },),) as unknown as Elysia;
}

function anonApp(): Elysia {
  return new Elysia({ name: "test-catalog-anon", },)
    .use(catalogRoutes({ database: db, config: {} as never, },),) as unknown as Elysia;
}

/**
 * @param app
 * @param path
 * @param init
 */
function call(app: Elysia, path: string, init?: RequestInit,): Promise<Response> {
  return app.handle(new Request(`http://localhost${path}`, init,),);
}

/**
 * @param app
 * @param method
 * @param path
 * @param body
 */
function send(app: Elysia, method: string, path: string, body?: unknown,): Promise<Response> {
  return call(
    app,
    path,
    body === undefined
      ? { method, }
      : {
        method,
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(body,),
      },
  );
}

/**
 * @param app
 * @param name
 * @param world
 */
async function createEntry(app: Elysia, name: string, world: string = worldId,): Promise<string> {
  const res = await send(app, "POST", `/api/rpg/worlds/${world}/bestiary-catalog`, {
    name,
    category: "monster",
    behaviour,
  },);

  expect(res.status,).toBe(200,);
  return ((await res.json()) as { id: string }).id;
}

describe("authentication", () => {
  test("every endpoint returns 401 unauthenticated", async () => {
    const anon = anonApp();
    const entryId = await createEntry(authedApp(), "Auth Wolf",);
    const paths = [
      ["GET", `/api/rpg/worlds/${worldId}/bestiary-catalog`,],
      ["POST", `/api/rpg/worlds/${worldId}/bestiary-catalog`,],
      ["GET", `/api/rpg/worlds/${worldId}/bestiary-catalog/${entryId}`,],
      ["PUT", `/api/rpg/worlds/${worldId}/bestiary-catalog/${entryId}`,],
      ["DELETE", `/api/rpg/worlds/${worldId}/bestiary-catalog/${entryId}`,],
      ["GET", `/api/rpg/worlds/${worldId}/locations/${locationId}/population`,],
    ] as const;

    for (const [method, path,] of paths) {
      const res = await send(
        anon,
        method,
        path,
        method === "GET" || method === "DELETE"
          ? undefined
          : { name: "X", category: "fauna", },
      );

      expect(res.status, `${method} ${path}`,).toBe(401,);
    }
  });
});

describe("authorization", () => {
  test("non-owner gets 403 on POST, PUT, DELETE but 200 on reads", async () => {
    const strangerId = uid();
    await insertUsers(db, `user-${strangerId}`, "Stranger", {
      id: strangerId,
      role: "user",
      status: "active",
      settings: "{}",
    } as never,);

    const stranger = authedApp(strangerId, "user",);
    const entryId = await createEntry(authedApp(), "Owner Wolf",);

    expect(
      (await send(stranger, "POST", `/api/rpg/worlds/${worldId}/bestiary-catalog`, {
        name: "Sneak",
        category: "fauna",
      },)).status,
    ).toBe(403,);

    expect(
      (await send(stranger, "PUT", `/api/rpg/worlds/${worldId}/bestiary-catalog/${entryId}`, {
        name: "Hijack",
      },)).status,
    ).toBe(403,);

    expect((await send(stranger, "DELETE", `/api/rpg/worlds/${worldId}/bestiary-catalog/${entryId}`,)).status,).toBe(
      403,
    );

    expect((await call(stranger, `/api/rpg/worlds/${worldId}/bestiary-catalog`,)).status,).toBe(200,);
    expect((await call(stranger, `/api/rpg/worlds/${worldId}/bestiary-catalog/${entryId}`,)).status,).toBe(200,);
    expect((await call(stranger, `/api/rpg/worlds/${worldId}/locations/${locationId}/population`,)).status,).toBe(200,);
  });
});

describe("not found", () => {
  test("unknown world on reads and writes", async () => {
    const app = authedApp();
    const missing = `/api/rpg/worlds/no-such-world/bestiary-catalog`;
    expect((await call(app, missing,)).status,).toBe(404,);
    expect((await send(app, "POST", missing, { name: "X", category: "fauna", },)).status,).toBe(404,);
    expect((await call(app, `${missing}/some-entry`,)).status,).toBe(404,);
    expect((await send(app, "PUT", `${missing}/some-entry`, { name: "X", },)).status,).toBe(404,);
    expect((await send(app, "DELETE", `${missing}/some-entry`,)).status,).toBe(404,);
    expect((await call(app, `/api/rpg/worlds/no-such-world/locations/${locationId}/population`,)).status,).toBe(404,);
  });

  test("unknown entry id returns 404 on GET, PUT, DELETE", async () => {
    const app = authedApp();
    const missing = `/api/rpg/worlds/${worldId}/bestiary-catalog/no-such-entry`;
    expect((await call(app, missing,)).status,).toBe(404,);
    expect((await send(app, "PUT", missing, { name: "X", },)).status,).toBe(404,);
    expect((await send(app, "DELETE", missing,)).status,).toBe(404,);
  });

  test("entry from world B requested via world A returns 404", async () => {
    const app = authedApp();
    const foreignId = await createEntry(app, "Foreign Wolf", otherWorldId,);
    expect((await call(app, `/api/rpg/worlds/${worldId}/bestiary-catalog/${foreignId}`,)).status,).toBe(
      404,
    );

    expect(
      (await send(app, "PUT", `/api/rpg/worlds/${worldId}/bestiary-catalog/${foreignId}`, {
        name: "Hijack",
      },)).status,
    ).toBe(404,);
  });

  test("unknown world on the population path returns 404", async () => {
    const res = await call(
      authedApp(),
      `/api/rpg/worlds/no-such-world/locations/${locationId}/population`,
    );

    expect(res.status,).toBe(404,);
  });

  test("foreign location population returns 404", async () => {
    const foreignLocation = uid();
    await insertLocations(db, otherWorldId, "Foreign Cave", { id: foreignLocation, } as never,);
    const res = await call(
      authedApp(),
      `/api/rpg/worlds/${worldId}/locations/${foreignLocation}/population`,
    );

    expect(res.status,).toBe(404,);
  });
});

describe("validation", () => {
  test("bad category and malformed behaviour return 422", async () => {
    const app = authedApp();
    const url = `/api/rpg/worlds/${worldId}/bestiary-catalog`;

    const badCategory = await send(app, "POST", url, { name: "X", category: "dragon", },);
    expect(badCategory.status,).toBe(422,);

    const badBehaviour = await send(app, "POST", url, {
      name: "X",
      category: "fauna",
      behaviour: { ...behaviour, aggressiveness: 5, },
    },);

    expect(badBehaviour.status,).toBe(422,);

    const entryId = await createEntry(app, "Valid Wolf",);
    expect(
      (await send(app, "PUT", `${url}/${entryId}`, {
        behaviour: { ...behaviour, pack: 0, },
      },)).status,
    ).toBe(422,);

    expect(
      (await send(app, "PUT", `${url}/${entryId}`, {
        category: "dragon",
      },)).status,
    ).toBe(422,);
  });
});

describe("happy paths", () => {
  test("full CRUD round-trip and population read", async () => {
    const app = authedApp();
    const url = `/api/rpg/worlds/${worldId}/bestiary-catalog`;

    const created = await (await send(app, "POST", url, {
      name: "Round Wolf",
      category: "monster",
      description: "test",
      behaviour,
      stats: { hp: 42, },
      xpReward: 10,
    },)).json() as { id: string; category: string; behaviour_json: string };

    expect(created.category,).toBe("monster",);
    expect(JSON.parse(created.behaviour_json,),).toEqual(behaviour,);

    const listed = await (await call(app, url,)).json() as { id: string }[];
    expect(listed.some((entry,) => entry.id === created.id),).toBe(true,);

    const fetched = await (await call(app, `${url}/${created.id}`,)).json() as { name: string };
    expect(fetched.name,).toBe("Round Wolf",);

    const updated = await (await send(app, "PUT", `${url}/${created.id}`, {
      name: "Round Wolf II",
    },)).json() as { name: string; description: string | null };

    expect(updated.name,).toBe("Round Wolf II",);
    expect(updated.description,).toBe("test",);

    // Population read for a location stocked by this species.
    const speciesId = await insertBestiaryEntries(db, worldId, "fauna", "Route Deer",);
    await insertLocationPopulation(db, locationId, speciesId, { count: 3, },);
    const population = await (await call(
      app,
      `/api/rpg/worlds/${worldId}/locations/${locationId}/population`,
    )).json() as { count: number; entries: { species_id: string; count: number }[] };

    expect(population.count,).toBeGreaterThanOrEqual(1,);
    expect(population.entries.some((row,) => row.species_id === speciesId && row.count === 3),).toBe(true,);

    const deleted = await send(app, "DELETE", `${url}/${created.id}`,);
    expect(deleted.status,).toBe(200,);
    expect((await call(app, `${url}/${created.id}`,)).status,).toBe(404,);
  });
});

describe("repopulation route validation", () => {
  const badRepopulation = {
    mode: "circadian",
    interval: 0,
    cap: 5,
    probabilityPerTick: 0.5,
  };

  test("bad repopulation in POST and PUT returns 422 like a bad category", async () => {
    const app = authedApp();
    const url = `/api/rpg/worlds/${worldId}/bestiary-catalog`;

    const post = await send(app, "POST", url, {
      name: "Bad Rule",
      category: "fauna",
      generation: { repopulation: badRepopulation, },
    },);

    expect(post.status,).toBe(422,);

    const created = await createEntry(app, "Rule Carrier",);
    const put = await send(app, "PUT", `${url}/${created}`, {
      generation: { repopulation: badRepopulation, },
    },);

    expect(put.status,).toBe(422,);
  });
});

describe("schema exports", () => {
  test("schema modules expose the catalog TypeBox definitions", () => {
    expect((bestiaryCategorySchema as { anyOf?: unknown[] }).anyOf,).toHaveLength(3,);
    expect(behaviourBody.properties,).toHaveProperty("aggressiveness",);
    expect(catalogEntryBody.properties,).toHaveProperty("category",);
    expect(catalogEntryPatchBody.type,).toBe("object",);
    expect(catalogWorldParams.properties,).toHaveProperty("worldId",);
    expect(catalogEntryParams.properties,).toHaveProperty("entryId",);
    expect(catalogLocationParams.properties,).toHaveProperty("locationId",);
  });
});
