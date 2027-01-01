// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Batch location route tests: auth, empty/oversized validation, partial
 * failure, success, and invalid target parent rejection.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertLocations, insertLocationStates, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { locationRoutes, } from "./locations-routes";
import type { HandleOpts, } from "./types";

const BASE = "http://localhost";

let db: Kysely<DB>;
let sqlite: TestDb["sqlite"];
let ownerId: string;
let otherId: string;
let worldId: string;

function appWithAuth(userId: string | null, userRole: string | null,): Elysia {
  return new Elysia({ name: `test-locations-batch-${userId ?? "anon"}`, },)
    .derive(() => ({ userId, userRole, }))
    .use(locationRoutes({ database: db, config: {} as Config, } as HandleOpts,),) as unknown as Elysia;
}

function post(
  app: Elysia,
  action: "delete" | "reparent",
  body: Record<string, unknown>,
): Promise<Response> {
  return app.handle(
    new Request(`${BASE}/api/worlds/${worldId}/locations/batch/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

beforeAll(async () => {
  const tdb = await createTestDb();
  db = tdb.db;
  sqlite = tdb.sqlite;
  ownerId = randomUUID();
  otherId = randomUUID();
  await insertUsers(db, `loc-batch-owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
  await insertUsers(db, `loc-batch-other-${otherId}`, "Other", { id: otherId, } as never,);
  worldId = await insertWorlds(db, ownerId, "Batch World", { id: randomUUID(), } as never,);
},);

afterAll(() => {
  sqlite.close();
},);

describe("POST /api/worlds/:worldId/locations/batch/delete", () => {
  test("anonymous caller is refused with 403", async () => {
    const res = await post(appWithAuth(null, null,), "delete", { ids: [randomUUID(),], },);
    expect(res.status,).toBe(403,);
  });

  test("non-owner caller is refused with 403", async () => {
    const res = await post(appWithAuth(otherId, "user",), "delete", { ids: [randomUUID(),], },);
    expect(res.status,).toBe(403,);
  });

  test("empty ids is rejected with 422", async () => {
    const res = await post(appWithAuth(ownerId, "solo",), "delete", { ids: [], },);
    expect(res.status,).toBe(422,);
  });

  test("more than 200 ids is rejected with 422", async () => {
    const ids = Array.from({ length: 201, }, () => randomUUID(),);
    const res = await post(appWithAuth(ownerId, "solo",), "delete", { ids, },);
    expect(res.status,).toBe(422,);
  });

  test("deletes locations and their states", async () => {
    const first = await insertLocations(db, worldId, "First",);
    const second = await insertLocations(db, worldId, "Second",);
    await insertLocationStates(db, first, worldId,);

    const res = await post(appWithAuth(ownerId, "solo",), "delete", { ids: [first, second,], },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, succeeded: [first, second,], failed: [], },);

    const rows = await db.selectFrom("locations",).select("id",).where("id", "in", [first, second,],)
      .execute();

    expect(rows,).toHaveLength(0,);
    const state = await db.selectFrom("location_states",).select("id",).where("location_id", "=", first,)
      .executeTakeFirst();

    expect(state,).toBeUndefined();
  });

  test("batched delete keeps per-id 404 for missing ids", async () => {
    const present = await insertLocations(db, worldId, "Present Batched",);
    const missing = randomUUID();

    const res = await post(appWithAuth(ownerId, "solo",), "delete", { ids: [missing, present,], },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({
      ok: false,
      succeeded: [present,],
      failed: [{ id: missing, reason: "not found", },],
    },);

    const row = await db.selectFrom("locations",).select("id",).where("id", "=", present,)
      .executeTakeFirst();

    expect(row,).toBeUndefined();
  });

  test("partial failure reports succeeded and failed ids", async () => {
    const lonely = await insertLocations(db, worldId, "Lonely",);
    const parent = await insertLocations(db, worldId, "Parent",);
    await insertLocations(db, worldId, "Child", { parent_location_id: parent, },);

    const res = await post(appWithAuth(ownerId, "solo",), "delete", { ids: [lonely, parent,], },);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      ok: boolean;
      succeeded: string[];
      failed: { id: string; reason: string }[];
    };

    expect(body.ok,).toBe(false,);
    expect(body.succeeded,).toEqual([lonely,],);
    expect(body.failed,).toHaveLength(1,);
    expect(body.failed[0]?.id,).toBe(parent,);
    expect(typeof body.failed[0]?.reason,).toBe("string",);

    const parentRow = await db.selectFrom("locations",).select("id",).where("id", "=", parent,)
      .executeTakeFirst();

    expect(parentRow,).toBeDefined();
  });
});

describe("POST /api/worlds/:worldId/locations/batch/reparent", () => {
  test("anonymous caller is refused with 403", async () => {
    const res = await post(appWithAuth(null, null,), "reparent", {
      ids: [randomUUID(),],
      targetParentId: null,
    },);

    expect(res.status,).toBe(403,);
  });

  test("non-owner caller is refused with 403", async () => {
    const res = await post(appWithAuth(otherId, "user",), "reparent", {
      ids: [randomUUID(),],
      targetParentId: null,
    },);

    expect(res.status,).toBe(403,);
  });

  test("empty ids is rejected with 422", async () => {
    const res = await post(appWithAuth(ownerId, "solo",), "reparent", {
      ids: [],
      targetParentId: null,
    },);

    expect(res.status,).toBe(422,);
  });

  test("more than 200 ids is rejected with 422", async () => {
    const ids = Array.from({ length: 201, }, () => randomUUID(),);
    const res = await post(appWithAuth(ownerId, "solo",), "reparent", {
      ids,
      targetParentId: null,
    },);

    expect(res.status,).toBe(422,);
  });

  test("invalid target parent is rejected with 422", async () => {
    const locationId = await insertLocations(db, worldId, "Invalid Target",);
    const app = appWithAuth(ownerId, "solo",);

    const badType = await post(app, "reparent", { ids: [locationId,], targetParentId: 123, },);
    expect(badType.status,).toBe(422,);

    const missing = await post(app, "reparent", { ids: [locationId,], },);
    expect(missing.status,).toBe(422,);
  });

  test("reparents locations under a valid target parent", async () => {
    const target = await insertLocations(db, worldId, "Target",);
    const moving = await insertLocations(db, worldId, "Moving",);

    const res = await post(appWithAuth(ownerId, "solo",), "reparent", {
      ids: [moving,],
      targetParentId: target,
    },);

    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, succeeded: [moving,], failed: [], },);

    const row = await db.selectFrom("locations",).select(["parent_location_id", "path",],)
      .where("id", "=", moving,).executeTakeFirst();

    expect(row?.parent_location_id,).toBe(target,);
    expect(row?.path,).toContain(target,);
  });

  test("partial failure reports succeeded and failed ids", async () => {
    const target = await insertLocations(db, worldId, "Target Two",);
    const moving = await insertLocations(db, worldId, "Moving Two",);
    const missingId = randomUUID();

    const res = await post(appWithAuth(ownerId, "solo",), "reparent", {
      ids: [moving, missingId,],
      targetParentId: target,
    },);

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      ok: boolean;
      succeeded: string[];
      failed: { id: string; reason: string }[];
    };

    expect(body.ok,).toBe(false,);
    expect(body.succeeded,).toEqual([moving,],);
    expect(body.failed,).toHaveLength(1,);
    expect(body.failed[0]?.id,).toBe(missingId,);
    expect(typeof body.failed[0]?.reason,).toBe("string",);
  });

  test("unexpected move failure does not echo the raw error message", async () => {
    createLogger({ level: "error", },);
    const tdb = await createTestDb();
    try {
      await insertUsers(tdb.db, `loc-batch-broken-${ownerId}`, "Owner", { id: ownerId, } as never,);
      const brokenWorldId = await insertWorlds(
        tdb.db,
        ownerId,
        "Broken World",
        { id: randomUUID(), } as never,
      );

      // Break the locations table so the move path throws an unexpected error.
      tdb.sqlite.run("DROP TABLE locations",);
      const app = new Elysia({ name: "test-locations-batch-broken", },)
        .derive(() => ({ userId: ownerId, userRole: "solo", }))
        .use(locationRoutes({ database: tdb.db, config: {} as Config, } as HandleOpts,),) as unknown as Elysia;

      const res = await app.handle(
        new Request(`${BASE}/api/worlds/${brokenWorldId}/locations/batch/reparent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ ids: [randomUUID(),], targetParentId: null, },),
        },),
      );

      expect(res.status,).toBe(200,);
      const body = await res.json() as { failed: { id: string; reason: string }[] };
      expect(body.failed[0]?.reason,).toBe("move failed",);
    } finally {
      tdb.sqlite.close();
    }
  });
});
