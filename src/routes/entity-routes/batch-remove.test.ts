// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Generic entity batch-remove route tests, using the actor-items config:
 * auth/ownership, empty/oversized validation, partial failure, success, and
 * writeGuard rejection.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActorItems,
  insertActors,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { batchRemoveRoutes, } from "./batch-remove";
import type { EntityConfig, } from "./types";

const BASE = "http://localhost";

const ITEM_CONFIG = {
  parentPrefix: "actors",
  parentParam: "actorId",
  entityPath: "items",
  entityName: "Item",
  tableName: "actor_items",
  parentFk: "actor_id",
  ownershipTable: "actors",
  ownershipFkColumn: "user_id",
  orderBy: [{ column: "sort_order", dir: "asc", },],
  fieldMappings: {},
  jsonFields: [],
  defaults: {},
  createRequired: [],
} as unknown as EntityConfig;

let db: Kysely<DB>;
let sqlite: TestDb["sqlite"];
let ownerId: string;
let otherId: string;
let ownerActor: string;

function appAs(userId: string | null, userRole: string | null,): Elysia {
  return new Elysia({ name: `test-entity-batch-remove-${userId ?? "anon"}`, },)
    .derive(() => ({ userId, userRole, }))
    .use(
      batchRemoveRoutes(ITEM_CONFIG, { database: db, config: {} as Config, }, "/api",),
    ) as unknown as Elysia;
}

function guardedAppAs(userId: string | null, userRole: string | null,): Elysia {
  const guarded: EntityConfig = {
    ...ITEM_CONFIG,
    writeGuard: async ({ existing, },) =>
      existing && existing.name === "Locked"
        ? { ok: false, status: 403, message: "item is locked", }
        : { ok: true, },
  };

  return new Elysia({ name: `test-entity-batch-remove-guarded-${userId ?? "anon"}`, },)
    .derive(() => ({ userId, userRole, }))
    .use(
      batchRemoveRoutes(guarded, { database: db, config: {} as Config, }, "/api",),
    ) as unknown as Elysia;
}

function post(app: Elysia, actorId: string, body: unknown,): Promise<Response> {
  return app.handle(
    new Request(`${BASE}/api/actors/${actorId}/items/batch/delete`, {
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
  await insertUsers(db, `entity-batch-owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
  await insertUsers(db, `entity-batch-other-${otherId}`, "Other", { id: otherId, } as never,);

  ownerActor = randomUUID();
  await insertActors(db, "Owner Actor", {
    id: ownerActor as never,
    actor_type: "user" as never,
    user_id: ownerId as never,
    owner_id: ownerId as never,
  },);
},);

afterAll(() => {
  sqlite.close();
},);

describe("POST /api/actors/:actorId/items/batch/delete", () => {
  test("anonymous caller is refused (404 via ownership check)", async () => {
    const itemId = await insertActorItems(db, ownerActor, "Item", "weapon" as never,);
    const res = await post(appAs(null, null,), ownerActor, { ids: [itemId,], },);
    expect(res.status,).toBe(404,);
  });

  test("non-owner caller is refused (404 via ownership check)", async () => {
    const itemId = await insertActorItems(db, ownerActor, "Item", "weapon" as never,);
    const res = await post(appAs(otherId, "user",), ownerActor, { ids: [itemId,], },);
    expect(res.status,).toBe(404,);
  });

  test("empty ids is rejected with 422", async () => {
    const res = await post(appAs(ownerId, "user",), ownerActor, { ids: [], },);
    expect(res.status,).toBe(422,);
  });

  test("more than 200 ids is rejected with 422", async () => {
    const ids = Array.from({ length: 201, }, () => randomUUID(),);
    const res = await post(appAs(ownerId, "user",), ownerActor, { ids, },);
    expect(res.status,).toBe(422,);
  });

  test("deletes valid items and reports success", async () => {
    const first = await insertActorItems(db, ownerActor, "Sword", "weapon" as never,);
    const second = await insertActorItems(db, ownerActor, "Shield", "armor" as never,);
    const res = await post(appAs(ownerId, "user",), ownerActor, { ids: [first, second,], },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, succeeded: [first, second,], failed: [], },);

    const rows = await db.selectFrom("actor_items",).select("id",).where("id", "in", [first, second,],)
      .execute();

    expect(rows,).toHaveLength(0,);
  });

  test("partial failure reports succeeded and failed ids", async () => {
    const valid = await insertActorItems(db, ownerActor, "Keep", "misc" as never,);
    const missing = randomUUID();

    const res = await post(appAs(ownerId, "user",), ownerActor, { ids: [valid, missing,], },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({
      ok: false,
      succeeded: [valid,],
      failed: [{ id: missing, reason: "not found", },],
    },);
  });

  test("writeGuard rejection blocks guarded items and allows the rest", async () => {
    const allowed = await insertActorItems(db, ownerActor, "Allowed", "misc" as never,);
    const locked = await insertActorItems(db, ownerActor, "Locked", "misc" as never,);

    const res = await post(guardedAppAs(ownerId, "user",), ownerActor, {
      ids: [allowed, locked,],
    },);

    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({
      ok: false,
      succeeded: [allowed,],
      failed: [{ id: locked, reason: "item is locked", },],
    },);

    const allowedRow = await db.selectFrom("actor_items",).select("id",).where("id", "=", allowed,)
      .executeTakeFirst();

    const lockedRow = await db.selectFrom("actor_items",).select("id",).where("id", "=", locked,)
      .executeTakeFirst();

    expect(allowedRow,).toBeUndefined();
    expect(lockedRow,).toBeDefined();
  });

  test("DB failure reports a static reason without echoing SQL", async () => {
    const itemId = await insertActorItems(db, ownerActor, "Throwing", "misc" as never,);
    const throwingDb = new Proxy(db, {
      get(target, prop,) {
        if (prop === "deleteFrom") {
          return () => {
            throw new Error("SQLITE_BUSY: database is locked",);
          };
        }

        const value = Reflect.get(target, prop,);
        return typeof value === "function" ? value.bind(target,) : value;
      },
    },) as unknown as Kysely<DB>;

    const app = new Elysia({ name: "test-entity-batch-remove-throwing", },)
      .derive(() => ({ userId: ownerId, userRole: "user", }))
      .use(
        batchRemoveRoutes(ITEM_CONFIG, { database: throwingDb, config: {} as Config, }, "/api",),
      ) as unknown as Elysia;

    const res = await post(app, ownerActor, { ids: [itemId,], },);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({
      ok: false,
      succeeded: [],
      failed: [{ id: itemId, reason: "delete failed", },],
    },);
  });
});
