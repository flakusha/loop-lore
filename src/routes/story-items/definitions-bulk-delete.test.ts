// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bulk item-definition batch-delete tests: multi-id success, placed instance
 * teardown, per-id 404 for unknown and foreign-world ids, duplicate handling,
 * chunking past the SQLITE variable headroom, ownership/validation errors,
 * and a forced statement failure returning a static reason.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { DB, } from "../../db/schema";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertItems, insertUsers, insertWorldItems, insertWorlds, } from "../../test-utils/insert-helpers";
import { storyItemDefinitionsRoutes, } from "./definitions";
import { handleBulkDeleteDefinitions, } from "./definitions-bulk-delete";

const BASE = "http://localhost";

let db: Kysely<DB>;
let sqlite: TestDb["sqlite"];
let ownerId: string;
let otherId: string;
let worldId: string;
let otherWorldId: string;

/**
 * @param userId
 * @param userRole
 * @param routeDb
 */
function appWithAuth(userId: string | null, userRole: string | null, routeDb: Kysely<DB> = db,): Elysia {
  return new Elysia({ name: `test-items-bulk-${userId ?? "anon"}`, },)
    .derive(() => ({ userId, userRole, }))
    .use(storyItemDefinitionsRoutes({ database: routeDb, },),) as unknown as Elysia;
}

/**
 * @param app
 * @param body
 */
function post(app: Elysia, body: unknown,): Promise<Response> {
  return app.handle(
    new Request(`${BASE}/api/worlds/${worldId}/items/batch/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

/**
 * @param name
 */
function makeItem(name: string,): Promise<string> {
  return insertItems(db, worldId, name, "weapon",);
}

beforeAll(async () => {
  const tdb = await createTestDb();
  db = tdb.db;
  sqlite = tdb.sqlite;
  ownerId = randomUUID();
  otherId = randomUUID();
  await insertUsers(db, `item-bulk-owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
  await insertUsers(db, `item-bulk-other-${otherId}`, "Other", { id: otherId, } as never,);
  worldId = await insertWorlds(db, ownerId, "Bulk Item World", { id: randomUUID(), } as never,);
  otherWorldId = await insertWorlds(db, otherId, "Bulk Other Item World", { id: randomUUID(), } as never,);
},);

afterAll(() => {
  sqlite.close();
},);

describe("POST /api/worlds/:worldId/items/batch/delete (bulk)", () => {
  test("deletes several item definitions and their placed instances, reporting every id in order", async () => {
    const first = await makeItem("Bulk First",);
    const second = await makeItem("Bulk Second",);
    const third = await makeItem("Bulk Third",);
    const instanceId = await insertWorldItems(db, worldId, second,);

    const res = await post(appWithAuth(ownerId, "user",), { ids: [first, second, third,], },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, succeeded: [first, second, third,], failed: [], },);

    const rows = await db.selectFrom("items",).select("id",).where("id", "in", [first, second, third,],)
      .execute();

    expect(rows,).toHaveLength(0,);

    const placed = await db.selectFrom("world_items",).select("id",).where("id", "=", instanceId,)
      .executeTakeFirst();

    expect(placed,).toBeUndefined();
  });

  test("keeps per-id 404 for a foreign-world id and deletes nothing there", async () => {
    const foreign = await insertItems(db, otherWorldId, "Bulk Foreign", "weapon",);
    const present = await makeItem("Bulk Present",);
    const foreignInstance = await insertWorldItems(db, otherWorldId, foreign,);

    const res = await post(appWithAuth(ownerId, "user",), { ids: [present, foreign,], },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({
      ok: false,
      succeeded: [present,],
      failed: [{ id: foreign, reason: "not found", },],
    },);

    const row = await db.selectFrom("items",).select("id",).where("id", "=", foreign,)
      .executeTakeFirst();

    expect(row,).toBeDefined();
    const instance = await db.selectFrom("world_items",).select("id",).where("id", "=", foreignInstance,)
      .executeTakeFirst();

    expect(instance,).toBeDefined();
  });

  test("duplicates consume a single deletion and report the repeat as not found", async () => {
    const present = await makeItem("Bulk Duplicate",);

    const res = await post(appWithAuth(ownerId, "user",), { ids: [present, present,], },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({
      ok: false,
      succeeded: [present,],
      failed: [{ id: present, reason: "not found", },],
    },);
  });

  test("chunks id lists past the variable headroom", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 105; i++) {
      ids.push(await makeItem(`Chunk ${i}`,),);
    }

    const res = await post(appWithAuth(ownerId, "user",), { ids, },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, succeeded: ids, failed: [], },);

    const rows = await db.selectFrom("items",).select("id",).where("id", "in", ids,).execute();
    expect(rows,).toHaveLength(0,);
  });

  test("rejects a non-owner with 403 and an empty id list with 422", async () => {
    const present = await makeItem("Protected Item",);

    const forbidden = await post(appWithAuth(otherId, "user",), { ids: [present,], },);
    expect(forbidden.status,).toBe(403,);

    const invalid = await post(appWithAuth(ownerId, "user",), { ids: [], },);
    expect(invalid.status,).toBe(422,);

    const row = await db.selectFrom("items",).select("id",).where("id", "=", present,).executeTakeFirst();
    expect(row,).toBeDefined();
  });

  test("the bare handler deletes a mixed list and reports the unknown ids", async () => {
    const present = await makeItem("Direct Present",);

    const res = await handleBulkDeleteDefinitions(db, worldId, [present, randomUUID(),],);
    expect(res.status,).toBe(200,);

    const body = await res.json() as { ok: boolean; succeeded: string[]; failed: { id: string }[] };
    expect(body.ok,).toBe(false,);
    expect(body.succeeded,).toEqual([present,],);
    expect(body.failed,).toHaveLength(1,);

    const row = await db.selectFrom("items",).select("id",).where("id", "=", present,).executeTakeFirst();
    expect(row,).toBeUndefined();
  });

  test("forced statement failure returns a static reason without leaking raw SQLite text", async () => {
    const doomed = await makeItem("Fallback Trigger",);
    const trigger = `fail_item_bulk_delete_${doomed.replaceAll("-", "_",)}`;
    sqlite.run(
      `CREATE TRIGGER "${trigger}" BEFORE DELETE ON items WHEN OLD.id = '${doomed}' BEGIN SELECT RAISE(ABORT, 'secret sql detail'); END`,
    );

    try {
      const res = await post(appWithAuth(ownerId, "user",), { ids: [doomed,], },);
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
