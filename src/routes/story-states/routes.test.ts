// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Story-state route tests — location state, NPC state, NPCs-at-location,
 * and world-state snapshots.
 *
 * Mounts storyStatesRoutes behind the same derive-auth harness as
 * stats.test.ts over a real in-memory DB. Covers success round-trips,
 * Elysia validation failures (422), and not-found paths (404) for
 * missing rows, foreign owners, and unauthenticated callers.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertLocations,
  insertLocationStates,
  insertNpcStates,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { handleNpcStates, } from "./handlers";
import { storyStatesRoutes, } from "./index";

const WORLD_ID = "11111111-1111-4111-8111-111111111111";
const LOCATION_ID = "22222222-2222-4222-8222-222222222222";
const NPC_ID = "33333333-3333-4333-8333-333333333333";
const MISSING_ID = "99999999-9999-4999-8999-999999999999";
const FOREIGN_WORLD_ID = "44444444-4444-4444-8444-444444444444";
const FOREIGN_LOCATION_ID = "55555555-5555-4555-8555-555555555555";
const FOREIGN_NPC_ID = "66666666-6666-4666-8666-666666666666";
const EMPTY_WORLD_ID = "77777777-7777-4777-8777-777777777777";

/**
 * @param db
 * @param userId
 * @param userRole
 */
function makeApp(db: Kysely<DB>, userId?: string, userRole?: string,) {
  const app = new Elysia({ name: "test-story-states", },);
  if (userId) {
    app.derive(() => ({ userId, userRole, }));
  }

  return app.use(storyStatesRoutes({ database: db, },),);
}

/**
 * @param url
 * @param body
 */
function putJson(url: string, body: unknown,): Request {
  return new Request(url, {
    method: "PUT",
    headers: { "content-type": "application/json", },
    body: JSON.stringify(body,),
  },);
}

/**
 * @param url
 * @param body
 */
function postJson(url: string, body: unknown,): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", },
    body: JSON.stringify(body,),
  },);
}

describe("story-state routes", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: "owner" as never, },);
    await insertUsers(db, "stranger", "Stranger", { id: "stranger" as never, },);
    await insertWorlds(db, "owner", "State World", { id: WORLD_ID as never, },);
    await insertLocations(db, WORLD_ID, "Tavern", { id: LOCATION_ID as never, },);
    await insertLocationStates(db, LOCATION_ID, WORLD_ID, { weather: "rainy", },);
    await insertActors(db, "Goblin", { id: NPC_ID as never, },);
    await insertNpcStates(db, NPC_ID, WORLD_ID, { location_id: LOCATION_ID, health: 10, },);
    await insertWorlds(db, "stranger", "Foreign World", { id: FOREIGN_WORLD_ID as never, },);
    await insertLocations(db, FOREIGN_WORLD_ID, "Foreign Keep", { id: FOREIGN_LOCATION_ID as never, },);
    await insertLocationStates(db, FOREIGN_LOCATION_ID, FOREIGN_WORLD_ID, { weather: "foggy", },);
    await insertActors(db, "Foreign Goblin", { id: FOREIGN_NPC_ID as never, },);
    await insertNpcStates(db, FOREIGN_NPC_ID, FOREIGN_WORLD_ID, {
      location_id: FOREIGN_LOCATION_ID,
      health: 50,
    },);

    await insertWorlds(db, "owner", "Empty World", { id: EMPTY_WORLD_ID as never, },);
  },);

  afterAll(() => sqlite.close());

  test("GET location state returns the seeded row", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/locations/${LOCATION_ID}/state`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { location_id: string; weather: string };
    expect(body.location_id,).toBe(LOCATION_ID,);
    expect(body.weather,).toBe("rainy",);
  });

  test("PUT location state applies the weather field and returns the row", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      putJson(`http://localhost/api/locations/${LOCATION_ID}/state`, {
        weather: "sunny",
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { id: string; location_id: string; updated_at: string; weather: string };
    expect(body.location_id,).toBe(LOCATION_ID,);
    expect(body.weather,).toBe("sunny",);
    expect(typeof body.updated_at,).toBe("string",);
  });

  test("PUT location state rejects the old state_key shape (422, no silent no-op)", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      putJson(`http://localhost/api/locations/${LOCATION_ID}/state`, {
        location_id: LOCATION_ID,
        state_key: "weather",
        state_value: "stormy",
      },),
    );

    expect(res.status,).toBe(422,);
  });

  test("PUT location state rejects a missing body (422)", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      putJson(`http://localhost/api/locations/${LOCATION_ID}/state`, {},),
    );

    expect(res.status,).toBe(422,);
  });

  test("GET location state returns 404 for unknown, foreign, and anon callers", async () => {
    const missing = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/locations/${MISSING_ID}/state`,),
    );

    expect(missing.status,).toBe(404,);
    const foreign = await makeApp(db, "stranger", "user",).handle(
      new Request(`http://localhost/api/locations/${LOCATION_ID}/state`,),
    );

    expect(foreign.status,).toBe(404,);
    const anon = await makeApp(db,).handle(
      new Request(`http://localhost/api/locations/${LOCATION_ID}/state`,),
    );

    expect(anon.status,).toBe(401,);
  });

  test("GET NPC state returns the seeded row", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/npc-states/${NPC_ID}`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { actor_id: string; world_id: string; health: number };
    expect(body.actor_id,).toBe(NPC_ID,);
    expect(body.world_id,).toBe(WORLD_ID,);
    expect(body.health,).toBe(10,);
  });

  test("PUT NPC state applies the health field and returns the row", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      putJson(`http://localhost/api/worlds/${WORLD_ID}/npc-states/${NPC_ID}`, {
        health: 7,
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { actor_id: string; updated_at: string; health: number };
    expect(body.actor_id,).toBe(NPC_ID,);
    expect(body.health,).toBe(7,);
    expect(typeof body.updated_at,).toBe("string",);
  });

  test("PUT NPC state rejects the old state_key shape (422, no silent no-op)", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      putJson(`http://localhost/api/worlds/${WORLD_ID}/npc-states/${NPC_ID}`, {
        npc_id: NPC_ID,
        state_key: "health",
        state_value: 1,
      },),
    );

    expect(res.status,).toBe(422,);
  });

  test("PUT NPC state rejects a missing body (422)", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      putJson(`http://localhost/api/worlds/${WORLD_ID}/npc-states/${NPC_ID}`, {},),
    );

    expect(res.status,).toBe(422,);
  });

  test("PUT NPC state accepts a locationId from the same world", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      putJson(`http://localhost/api/worlds/${WORLD_ID}/npc-states/${NPC_ID}`, {
        locationId: LOCATION_ID,
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { location_id: string };
    expect(body.location_id,).toBe(LOCATION_ID,);
  });

  test("PUT NPC state rejects a foreign-world locationId without writing", async () => {
    const before = await db
      .selectFrom("npc_states",)
      .select(["health", "location_id",],)
      .where("actor_id", "=", NPC_ID,)
      .where("world_id", "=", WORLD_ID,)
      .executeTakeFirstOrThrow();

    const res = await makeApp(db, "owner", "user",).handle(
      putJson(`http://localhost/api/worlds/${WORLD_ID}/npc-states/${NPC_ID}`, {
        health: 99,
        locationId: FOREIGN_LOCATION_ID,
      },),
    );

    expect(res.status,).toBe(404,);
    expect((await res.json() as { error: string }).error,).toBe("Location not found",);
    const after = await db
      .selectFrom("npc_states",)
      .select(["health", "location_id",],)
      .where("actor_id", "=", NPC_ID,)
      .where("world_id", "=", WORLD_ID,)
      .executeTakeFirstOrThrow();

    expect(after,).toEqual(before,);
  });

  test("PUT NPC state returns 404 for an unknown npc id", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      putJson(`http://localhost/api/worlds/${WORLD_ID}/npc-states/${MISSING_ID}`, {
        health: 42,
      },),
    );

    expect(res.status,).toBe(404,);
    expect((await res.json() as { error: string }).error,).toBe("NPC state not found",);
    const row = await db
      .selectFrom("npc_states",)
      .select("id",)
      .where("actor_id", "=", MISSING_ID,)
      .executeTakeFirst();

    expect(row,).toBeUndefined();
  });

  test("GET NPC state returns 404 for unknown, foreign, and anon callers", async () => {
    const missing = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/npc-states/${MISSING_ID}`,),
    );

    expect(missing.status,).toBe(404,);
    const foreign = await makeApp(db, "stranger", "user",).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/npc-states/${NPC_ID}`,),
    );

    expect(foreign.status,).toBe(404,);
    const anon = await makeApp(db,).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/npc-states/${NPC_ID}`,),
    );

    expect(anon.status,).toBe(404,);
  });

  test("GET NPC states lists every state row in a world", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/npc-states`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      data: Array<{ actor_id: string; location_id: string | null; health: number }>;
    };

    expect(body.data,).toHaveLength(1,);
    expect(body.data[0]!.actor_id,).toBe(NPC_ID,);
    expect(body.data[0]!.location_id,).toBe(LOCATION_ID,);
    expect(typeof body.data[0]!.health,).toBe("number",);
  });

  test("GET NPC states returns an empty list for a world with no state rows", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/worlds/${EMPTY_WORLD_ID}/npc-states`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: unknown[] };
    expect(body.data,).toEqual([],);
  });

  test("GET NPC states denies foreign, unknown, and unauthenticated callers", async () => {
    const foreign = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/worlds/${FOREIGN_WORLD_ID}/npc-states`,),
    );

    expect(foreign.status,).toBe(404,);
    const unknown = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/worlds/${MISSING_ID}/npc-states`,),
    );

    expect(unknown.status,).toBe(404,);
    const anon = await makeApp(db,).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/npc-states`,),
    );

    expect(anon.status,).toBe(404,);
  });

  test("GET NPCs-at-location lists the NPC at the tavern", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/npcs-at/${LOCATION_ID}`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { actor_id: string; display_name: string }[];
    expect(body.length,).toBe(1,);
    expect(body[0]!.actor_id,).toBe(NPC_ID,);
    expect(body[0]!.display_name,).toBe("Goblin",);
  });

  test("GET NPCs-at-location returns 404 for unknown worlds and anon callers", async () => {
    const missing = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/worlds/${MISSING_ID}/npcs-at/${LOCATION_ID}`,),
    );

    expect(missing.status,).toBe(404,);
    const anon = await makeApp(db,).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/npcs-at/${LOCATION_ID}`,),
    );

    expect(anon.status,).toBe(404,);
  });

  test("GET NPCs-at-location rejects a location in an inaccessible world", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/npcs-at/${FOREIGN_LOCATION_ID}`,),
    );

    expect(res.status,).toBe(404,);
    const body = await res.json() as { error: string };
    expect(body.error,).toBe("Location not found",);
  });

  test("GET world states starts empty, POST creates a snapshot, GET lists it", async () => {
    const authed = makeApp(db, "owner", "user",);
    const empty = await authed.handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/states`,),
    );

    expect(empty.status,).toBe(200,);
    const emptyBody = await empty.json() as { data: unknown[]; pagination: { total: number } };
    expect(emptyBody.pagination.total,).toBe(0,);
    expect(emptyBody.data,).toEqual([],);

    const created = await authed.handle(
      postJson(`http://localhost/api/worlds/${WORLD_ID}/states`, { description: "snap-1", },),
    );

    expect(created.status,).toBe(201,);
    const createdBody = await created.json() as { id: string };
    expect(typeof createdBody.id,).toBe("string",);

    const listed = await authed.handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/states`,),
    );

    expect(listed.status,).toBe(200,);
    const listedBody = await listed.json() as {
      data: { id: string }[];
      pagination: { total: number };
    };

    expect(listedBody.pagination.total,).toBe(1,);
    expect(listedBody.data[0]!.id,).toBe(createdBody.id,);
  });

  test("world states return 404 for unknown worlds and anon callers", async () => {
    const missing = await makeApp(db, "owner", "user",).handle(
      new Request(`http://localhost/api/worlds/${MISSING_ID}/states`,),
    );

    expect(missing.status,).toBe(404,);
    const missingPost = await makeApp(db, "owner", "user",).handle(
      postJson(`http://localhost/api/worlds/${MISSING_ID}/states`, { description: "x", },),
    );

    expect(missingPost.status,).toBe(404,);
    const anon = await makeApp(db,).handle(
      new Request(`http://localhost/api/worlds/${WORLD_ID}/states`,),
    );

    expect(anon.status,).toBe(404,);
  });

  test("handleNpcStates lists the seeded NPC state rows for the owner", async () => {
    const res = await handleNpcStates(db, WORLD_ID, "owner", "user",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: Array<{ actor_id: string; location_id: string | null }> };
    expect(body.data.map((row,) => row.actor_id),).toEqual([NPC_ID,],);
    expect(body.data[0]!.location_id,).toBe(LOCATION_ID,);
  });

  test("handleNpcStates returns an empty list for a world with no state rows", async () => {
    const res = await handleNpcStates(db, EMPTY_WORLD_ID, "owner", "user",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: unknown[] };
    expect(body.data,).toEqual([],);
  });

  test("handleNpcStates denies foreign, unknown, and anonymous callers", async () => {
    for (
      const [worldId, userId, userRole,] of [
        [WORLD_ID, "stranger", "user",],
        [MISSING_ID, "owner", "user",],
        [WORLD_ID, null, null,],
      ] as const
    ) {
      const res = await handleNpcStates(db, worldId, userId, userRole,);
      expect(res.status,).toBe(404,);
      const body = await res.json() as { error: string };
      expect(body.error,).toBe("World not found",);
    }
  });

  test("handleNpcStates lets a role with admin.world list a world owned by someone else", async () => {
    const res = await handleNpcStates(db, WORLD_ID, "stranger", "tester",);
    expect(res.status,).toBe(200,);
  });
});
