// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin worlds batch route tests: auth gating, empty/oversized id validation,
 * partial failure on FK-constrained worlds, and the success case.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertLocations, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { worldsRoutes, } from "./worlds";

const BASE = "http://localhost";

let db: Kysely<DB>;
let sqlite: TestDb["sqlite"];
let ownerId: string;

function appAs(userRole: string | null,): Elysia {
  return new Elysia({ name: `test-admin-worlds-batch-${userRole ?? "anon"}`, },)
    .derive(() => ({ userId: userRole ? `u-${userRole}` : null, userRole, }))
    .use(worldsRoutes({ database: db, config: {} as Config, }, "/api",),) as unknown as Elysia;
}

function post(app: Elysia, ids: string[],): Promise<Response> {
  return app.handle(
    new Request(`${BASE}/api/admin/worlds/batch/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify({ ids, },),
    },),
  );
}

beforeAll(async () => {
  const tdb = await createTestDb();
  db = tdb.db;
  sqlite = tdb.sqlite;
  ownerId = randomUUID();
  await insertUsers(db, `worlds-batch-owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
},);

afterAll(() => {
  sqlite.close();
},);

describe("POST /api/admin/worlds/batch/delete", () => {
  test("anonymous caller gets 401", async () => {
    const res = await post(appAs(null,), [randomUUID(),],);
    expect(res.status,).toBe(401,);
  });

  test("non-admin caller gets 403", async () => {
    const res = await post(appAs("user",), [randomUUID(),],);
    expect(res.status,).toBe(403,);
  });

  test("empty ids is rejected with 422", async () => {
    const res = await post(appAs("admin",), [],);
    expect(res.status,).toBe(422,);
  });

  test("more than 100 ids is rejected with 422", async () => {
    const ids = Array.from({ length: 101, }, () => randomUUID(),);
    const res = await post(appAs("admin",), ids,);
    expect(res.status,).toBe(422,);
  });

  test("partial failure reports succeeded and failed ids", async () => {
    const cleanId = await insertWorlds(db, ownerId, "Deletable", { id: randomUUID(), } as never,);
    const blockedId = await insertWorlds(db, ownerId, "Has Location", { id: randomUUID(), } as never,);
    await insertLocations(db, blockedId, "Pinned",);

    const res = await post(appAs("admin",), [cleanId, blockedId,],);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      ok: boolean;
      succeeded: string[];
      failed: { id: string; reason: string }[];
    };

    expect(body.ok,).toBe(false,);
    expect(body.succeeded,).toEqual([cleanId,],);
    expect(body.failed,).toHaveLength(1,);
    expect(body.failed[0]?.id,).toBe(blockedId,);
    expect(typeof body.failed[0]?.reason,).toBe("string",);

    const cleanRow = await db.selectFrom("worlds",).select("id",).where("id", "=", cleanId,)
      .executeTakeFirst();

    const blockedRow = await db.selectFrom("worlds",).select("id",).where("id", "=", blockedId,)
      .executeTakeFirst();

    expect(cleanRow,).toBeUndefined();
    expect(blockedRow,).toBeDefined();
  });

  test("deletes valid worlds and reports success", async () => {
    const worldId = await insertWorlds(db, ownerId, "Batch Delete", { id: randomUUID(), } as never,);
    const res = await post(appAs("admin",), [worldId,],);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, succeeded: [worldId,], failed: [], },);

    const row = await db.selectFrom("worlds",).select("id",).where("id", "=", worldId,)
      .executeTakeFirst();

    expect(row,).toBeUndefined();
  });
});
