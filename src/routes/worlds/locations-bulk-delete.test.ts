// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bulk location batch-delete tests: multi-id success, per-id 404 for unknown
 * and foreign-world ids, chunking past the SQLITE variable headroom, and a
 * compiled-query count that stays flat as the id list grows.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { Config, } from "../../config/schema";
import { createSqliteDialect, } from "../../db";
import type { DB, } from "../../db/schema";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertLocations, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { handleBulkDeleteLocations, } from "./locations-bulk-delete";
import { locationRoutes, } from "./locations-routes";
import type { HandleOpts, } from "./types";

const BASE = "http://localhost";

let db: Kysely<DB>;
let sqlite: TestDb["sqlite"];
let ownerId: string;
let otherId: string;
let worldId: string;
let otherWorldId: string;

function appWithAuth(userId: string | null, userRole: string | null, routeDb: Kysely<DB> = db,): Elysia {
  return new Elysia({ name: `test-locations-bulk-${userId ?? "anon"}`, },)
    .derive(() => ({ userId, userRole, }))
    .use(locationRoutes({ database: routeDb, config: {} as Config, } as HandleOpts,),) as unknown as Elysia;
}

function post(app: Elysia, body: Record<string, unknown>,): Promise<Response> {
  return app.handle(
    new Request(`${BASE}/api/worlds/${worldId}/locations/batch/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

/**
 * Builds a second Kysely instance over the same in-memory SQLite handle with
 * a query logger, so tests can count compiled statements issued through the
 * route. The main `db` keeps serving fixture inserts outside the counted
 * window.
 *
 * @returns {{ db: Kysely<DB>; reset: () => void; count: () => number }}
 */
function makeCountingDb(): { db: Kysely<DB>; reset: () => void; count: () => number } {
  let count = 0;
  const countingDb = new Kysely<DB>({
    dialect: createSqliteDialect(sqlite,),
    log: (event,) => {
      if (event.level === "query") {
        count++;
      }
    },
  },);

  return {
    db: countingDb,
    reset: () => {
      count = 0;
    },
    count: () => count,
  };
}

beforeAll(async () => {
  const tdb = await createTestDb();
  db = tdb.db;
  sqlite = tdb.sqlite;
  ownerId = randomUUID();
  otherId = randomUUID();
  await insertUsers(db, `loc-bulk-owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
  await insertUsers(db, `loc-bulk-other-${otherId}`, "Other", { id: otherId, } as never,);
  worldId = await insertWorlds(db, ownerId, "Bulk World", { id: randomUUID(), } as never,);
  otherWorldId = await insertWorlds(db, otherId, "Bulk Other World", { id: randomUUID(), } as never,);
},);

afterAll(() => {
  sqlite.close();
},);

describe("POST /api/worlds/:worldId/locations/batch/delete (bulk)", () => {
  test("deletes several locations and reports every id in order", async () => {
    const first = await insertLocations(db, worldId, "Bulk First",);
    const second = await insertLocations(db, worldId, "Bulk Second",);
    const third = await insertLocations(db, worldId, "Bulk Third",);

    const res = await post(appWithAuth(ownerId, "solo",), { ids: [first, second, third,], },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, succeeded: [first, second, third,], failed: [], },);

    const rows = await db.selectFrom("locations",).select("id",).where("id", "in", [first, second, third,],)
      .execute();

    expect(rows,).toHaveLength(0,);
  });

  test("keeps per-id 404 for a foreign-world id and deletes nothing there", async () => {
    const foreign = await insertLocations(db, otherWorldId, "Bulk Foreign",);
    const present = await insertLocations(db, worldId, "Bulk Present",);

    const res = await post(appWithAuth(ownerId, "solo",), { ids: [present, foreign,], },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({
      ok: false,
      succeeded: [present,],
      failed: [{ id: foreign, reason: "not found", },],
    },);

    const row = await db.selectFrom("locations",).select("id",).where("id", "=", foreign,)
      .executeTakeFirst();

    expect(row,).toBeDefined();
  });

  test("compiled-query count stays flat as the id list grows", async () => {
    const threeIds = await Promise.all([
      insertLocations(db, worldId, "Count A",),
      insertLocations(db, worldId, "Count B",),
      insertLocations(db, worldId, "Count C",),
    ],);

    const sixIds = await Promise.all([
      insertLocations(db, worldId, "Count D",),
      insertLocations(db, worldId, "Count E",),
      insertLocations(db, worldId, "Count F",),
      insertLocations(db, worldId, "Count G",),
      insertLocations(db, worldId, "Count H",),
      insertLocations(db, worldId, "Count I",),
    ],);

    const counter = makeCountingDb();

    counter.reset();
    const small = await post(appWithAuth(ownerId, "solo", counter.db,), { ids: threeIds, },);
    const smallCount = counter.count();
    expect((await small.json() as { ok: boolean }).ok,).toBe(true,);

    counter.reset();
    const large = await post(appWithAuth(ownerId, "solo", counter.db,), { ids: sixIds, },);
    const largeCount = counter.count();
    expect((await large.json() as { ok: boolean }).ok,).toBe(true,);

    expect(largeCount,).toBe(smallCount,);
    expect(smallCount,).toBeLessThan(threeIds.length * 3,);
  });

  test("chunks id lists past the variable headroom", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 105; i++) {
      ids.push(await insertLocations(db, worldId, `Chunk ${i}`,),);
    }

    const counter = makeCountingDb();
    counter.reset();
    const res = await post(appWithAuth(ownerId, "solo", counter.db,), { ids, },);
    const queries = counter.count();
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, succeeded: ids, failed: [], },);

    // Ownership check (2 statements) plus one probe and three statements per
    // 100-id chunk: 2 + (2 + 6).
    expect(queries,).toBe(11,);

    const rows = await db.selectFrom("locations",).select("id",).where("id", "in", ids,).execute();
    expect(rows,).toHaveLength(0,);
  });

  test("the bare handler deletes a mixed list and reports the unknown ids", async () => {
    const present = await insertLocations(db, worldId, "Direct Present",);

    const res = await handleBulkDeleteLocations(db, worldId, [present, randomUUID(),],);
    expect(res.status,).toBe(200,);

    const body = await res.json() as { ok: boolean; succeeded: string[]; failed: { id: string }[] };
    expect(body.ok,).toBe(false,);
    expect(body.succeeded,).toEqual([present,],);
    expect(body.failed,).toHaveLength(1,);

    const row = await db.selectFrom("locations",).select("id",).where("id", "=", present,).executeTakeFirst();
    expect(row,).toBeUndefined();
  });

  test("fallback matches batched duplicate semantics with a consumed set", async () => {
    const present = await insertLocations(db, worldId, "Fallback Duplicate",);
    const foreign = await insertLocations(db, otherWorldId, "Fallback Foreign",);

    const res = await post(appWithAuth(ownerId, "solo",), { ids: [present, present, foreign, foreign,], },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({
      ok: false,
      succeeded: [present,],
      failed: [
        { id: present, reason: "not found", },
        { id: foreign, reason: "not found", },
        { id: foreign, reason: "not found", },
      ],
    },);
  });

  test("forced statement failure returns a static reason without leaking raw SQLite text", async () => {
    const doomed = await insertLocations(db, worldId, "Fallback Trigger",);
    const trigger = `fail_bulk_delete_${doomed.replaceAll("-", "_",)}`;
    sqlite.run(
      `CREATE TRIGGER "${trigger}" BEFORE DELETE ON locations WHEN OLD.id = '${doomed}' BEGIN SELECT RAISE(ABORT, 'secret sql detail'); END`,
    );

    try {
      const res = await post(appWithAuth(ownerId, "solo",), { ids: [doomed,], },);
      expect(res.status,).toBe(200,);
      const body = await res.text();
      expect(body,).not.toContain("secret sql detail",);
      expect(JSON.parse(body,),).toMatchObject({
        ok: false,
        succeeded: [],
        failed: [{ id: doomed, reason: "delete failed", },],
      },);
    } finally {
      sqlite.run(`DROP TRIGGER "${trigger}"`,);
    }
  });
});
