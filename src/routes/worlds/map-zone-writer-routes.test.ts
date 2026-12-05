// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/routes/worlds/map-zone-writer-routes.test.ts — round trips through the
 * real zone plugin: create, PUT, anchor, DELETE, plus world/owner rejects.
 */
import type { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type {
  Kysely,
  KyselyPlugin,
  PluginTransformQueryArgs,
  PluginTransformResultArgs,
  RootOperationNode,
} from "kysely";
import type { Config, } from "../../config/schema";
import { WorldVisibility, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertLocations, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { createMap, MapError, upsertZone, } from "../../worlds/maps";
import { mapZoneRoutes, } from "./map-zone-routes";
import type { HandleOpts, } from "./types";

const PREFIX = "/api/v1";
const OWNER = "user-owner";
const STRANGER = "user-stranger";
const W1 = "w1";
const W2 = "w2";
const BODY = { name: "Vale", x: 10, y: 20, width: 5, height: 4, } as const;

let db: Kysely<DB>;
let sqlite: Database;
let mapId: string;
let foreignMapId: string;
let locationId: string;
let foreignLocationId: string;

/** Mount the real plugin behind an injected session identity. */
function appFor(userId: string | null, database: Kysely<DB> = db,): Elysia {
  return new Elysia({ name: "test-worlds-map-zone-writer", },)
    .derive({ as: "scoped", }, () => ({ userId, userRole: userId === null ? null : "user", }),)
    .use(mapZoneRoutes({ database, config: {} as Config, } as HandleOpts, PREFIX,),) as unknown as Elysia;
}

function request(
  userId: string | null,
  method: string,
  path: string,
  body?: Record<string, unknown>,
  database: Kysely<DB> = db,
): Promise<Response> {
  return appFor(userId, database,).handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json", },
      body: body === undefined ? undefined : JSON.stringify(body,),
    },),
  );
}

function zonesUrl(world = W1, map = mapId,): string {
  return `${PREFIX}/worlds/${world}/maps/${map}/zones`;
}

function zoneUrl(zoneId: string,): string {
  return `${zonesUrl()}/${zoneId}`;
}

async function createZone(userId = OWNER,): Promise<string> {
  const res = await request(userId, "POST", zonesUrl(), BODY,);
  expect(res.status,).toBe(201,);
  return ((await res.json()) as { id: string }).id;
}

async function createForeignZone(): Promise<string> {
  return (await upsertZone(db, {
    mapId: foreignMapId,
    input: { name: "Foreign", x: 0, y: 0, width: 2, height: 2, },
  },)).id;
}

/** Zone name read straight from the DB, bypassing the route under test. */
async function zoneName(zoneId: string,): Promise<string | undefined> {
  const row = await db.selectFrom("map_zones",).select("name",).where("id", "=", zoneId,)
    .executeTakeFirst();

  return row?.name;
}

/**
 * Simulate an ownership change landing right before the write phase. The old
 * sequential shape never opens a transaction, so its guard has already passed.
 */
function dbMovedBeforeWrite(): Kysely<DB> {
  return new Proxy(db, {
    get(target, prop, receiver,) {
      if (prop === "transaction") {
        return () => {
          sqlite.query("UPDATE world_maps SET world_id = ? WHERE id = ?",).run(W2, mapId,);
          return target.transaction();
        };
      }

      const value = Reflect.get(target, prop, receiver,);
      return typeof value === "function" ? value.bind(target,) : value;
    },
  },);
}

/** Make the writer's UPDATE/DELETE fail after a separate mutation landed. */
function dbFailingAfterWrite(zoneId: string,): Kysely<DB> {
  const writes = new WeakSet<object>();
  const plugin = {
    transformQuery(args: PluginTransformQueryArgs,): RootOperationNode {
      const { kind, } = args.node as { kind?: string };
      if (kind === "UpdateQueryNode" || kind === "DeleteQueryNode") {
        writes.add(args.queryId,);
      }

      return args.node;
    },
    async transformResult(args: PluginTransformResultArgs,) {
      if (writes.has(args.queryId,)) {
        sqlite.query("UPDATE map_zones SET name = 'PARTIAL' WHERE id = ?",).run(zoneId,);
        throw new MapError("injected write failure",);
      }

      return args.result;
    },
  } satisfies KyselyPlugin;

  return db.withPlugin(plugin,);
}

beforeEach(async () => {
  ({ db, sqlite, } = await createTestDb());
  await insertUsers(db, "owner", "Owner", { id: OWNER, },);
  await insertUsers(db, "stranger", "Stranger", { id: STRANGER, },);
  await insertWorlds(db, OWNER, "Home", { id: W1, visibility: WorldVisibility.Public, },);
  await insertWorlds(db, STRANGER, "Away", { id: W2, visibility: WorldVisibility.Public, },);
  mapId = (await createMap(db, W1, { name: "Home Map", width: 50, height: 50, },)).id;
  foreignMapId = (await createMap(db, W2, { name: "Away Map", width: 50, height: 50, },)).id;
  locationId = await insertLocations(db, W1, "Town",);
  foreignLocationId = await insertLocations(db, W2, "Outsider",);
},);

afterEach(async () => {
  await db.destroy();
},);

describe("map zone writer routes", () => {
  test("create -> PUT -> anchor -> DELETE round trip preserves the read surface", async () => {
    const zoneId = await createZone();
    const updated = await request(OWNER, "PUT", zoneUrl(zoneId,), {
      ...BODY,
      zoneId,
      name: "Renamed",
      x: 0,
      y: 0,
      width: 3,
      height: 3,
    },);

    expect(updated.status,).toBe(200,);
    const updatedZone = (await updated.json()) as { name: string; x: number; locationId: string | null };
    expect(updatedZone.name,).toBe("Renamed",);
    expect(updatedZone.x,).toBe(0,);
    expect(updatedZone.locationId,).toBeNull();

    const anchored = await request(OWNER, "POST", `${zoneUrl(zoneId,)}/anchor`, { locationId, },);
    expect(anchored.status,).toBe(200,);
    expect(((await anchored.json()) as { locationId: string }).locationId,).toBe(locationId,);

    const listed = await request(OWNER, "GET", zonesUrl(),);
    expect(listed.status,).toBe(200,);
    const zones = (await listed.json()) as { data: { id: string; locationId: string }[] };
    expect(zones.data[0]?.id,).toBe(zoneId,);
    expect(zones.data[0]?.locationId,).toBe(locationId,);

    const deleted = await request(OWNER, "DELETE", zoneUrl(zoneId,),);
    expect(deleted.status,).toBe(200,);
    expect(((await deleted.json()) as { data: { deleted: boolean } }).data.deleted,).toBe(true,);

    const after = await request(OWNER, "GET", zonesUrl(),);
    expect(((await after.json()) as { data: unknown[] }).data,).toEqual([],);
  });

  test("POST with zoneId updates in place; a cross-world zoneId is rejected", async () => {
    const zoneId = await createZone();
    const updated = await request(OWNER, "POST", zonesUrl(), { ...BODY, zoneId, name: "Via Post", },);

    expect(updated.status,).toBe(201,);
    expect(((await updated.json()) as { name: string }).name,).toBe("Via Post",);

    const foreignZoneId = await createForeignZone();
    const rejected = await request(OWNER, "POST", zonesUrl(), { ...BODY, zoneId: foreignZoneId, },);
    expect(rejected.status,).toBe(400,);
  });

  test("PUT rejects a mismatched body zoneId and a zone outside the world", async () => {
    const zoneId = await createZone();
    const mismatch = await request(OWNER, "PUT", zoneUrl(zoneId,), { ...BODY, zoneId: "other", },);
    expect(mismatch.status,).toBe(400,);

    const foreignZoneId = await createForeignZone();
    const crossWorld = await request(OWNER, "PUT", zoneUrl(foreignZoneId,), BODY,);
    expect(crossWorld.status,).toBe(404,);
  });

  test("DELETE rejects a cross-world zone; non-owners cannot PUT or DELETE", async () => {
    const zoneId = await createZone();
    const foreignZoneId = await createForeignZone();

    expect((await request(OWNER, "DELETE", zoneUrl(foreignZoneId,),)).status,).toBe(404,);
    expect((await request(STRANGER, "PUT", zoneUrl(zoneId,), BODY,)).status,).toBe(403,);
    expect((await request(STRANGER, "DELETE", zoneUrl(zoneId,),)).status,).toBe(403,);
    expect((await request(OWNER, "GET", zonesUrl(),)).status,).toBe(200,);

    const zones = (await (await request(OWNER, "GET", zonesUrl(),)).json()) as { data: unknown[] };
    expect(zones.data.length,).toBe(1,);
  });

  test("anchor rejects a location from another world", async () => {
    const zoneId = await createZone();
    const rejected = await request(OWNER, "POST", `${zoneUrl(zoneId,)}/anchor`, {
      locationId: foreignLocationId,
    },);

    expect(rejected.status,).toBe(400,);
    const zones = (await (await request(OWNER, "GET", zonesUrl(),)).json()) as {
      data: { locationId: string | null }[];
    };

    expect(zones.data[0]?.locationId,).toBeNull();
  });

  test("point resolve still returns the covering zone", async () => {
    const zoneId = await createZone();
    const res = await request(
      OWNER,
      "GET",
      `${PREFIX}/worlds/${W1}/maps/${mapId}/zone-at?x=12&y=21&z=0`,
    );

    expect(res.status,).toBe(200,);
    expect(((await res.json()) as { data: { id: string } }).data.id,).toBe(zoneId,);
  });

  test("PUT refuses a zone moved out of the world before the write", async () => {
    const zoneId = await createZone();
    const res = await request(
      OWNER,
      "PUT",
      zoneUrl(zoneId,),
      { ...BODY, name: "Renamed", zoneId, },
      dbMovedBeforeWrite(),
    );

    expect(res.status,).toBe(404,);
    expect(((await res.json()) as { error: string }).error,).toBe("Zone not found",);
    expect(await zoneName(zoneId,),).toBe("Vale",);
  });

  test("DELETE refuses a zone moved out of the world before the write", async () => {
    const zoneId = await createZone();
    const res = await request(OWNER, "DELETE", zoneUrl(zoneId,), undefined, dbMovedBeforeWrite(),);

    expect(res.status,).toBe(404,);
    expect(await zoneName(zoneId,),).toBe("Vale",);
  });

  test("a failed PUT rolls back the partial mutation", async () => {
    const zoneId = await createZone();
    const res = await request(
      OWNER,
      "PUT",
      zoneUrl(zoneId,),
      { ...BODY, name: "Renamed", zoneId, },
      dbFailingAfterWrite(zoneId,),
    );

    expect(res.status,).toBe(400,);
    expect(await zoneName(zoneId,),).toBe("Vale",);
  });

  test("a failed DELETE rolls back the partial mutation", async () => {
    const zoneId = await createZone();
    const res = await request(
      OWNER,
      "DELETE",
      zoneUrl(zoneId,),
      undefined,
      dbFailingAfterWrite(zoneId,),
    );

    expect(res.status,).toBe(400,);
    expect(await zoneName(zoneId,),).toBe("Vale",);
  });
});
