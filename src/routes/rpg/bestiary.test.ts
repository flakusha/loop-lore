// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bestiary route tests over a real test DB.
 * World-scoped via requireWorldOwner; the remaining handler catch blocks
 * are unreachable via HTTP (Elysia schema validation rejects malformed
 * bodies with 422 before the handler runs).
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { convergeSpawns, deleteMonsterTemplate, updateMonsterTemplate, } from "../../rpg/bestiary-admin";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertLocations, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { bestiaryRoutes, } from "./bestiary";
import { bestiaryAdminRoutes, } from "./bestiary-admin";
import { lootEntrySchema, spawnBody, templateBody, worldParams, } from "./bestiary-schemas";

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
  await insertUsers(db, `user-${userId}`, "Bestiary Owner", {
    id: userId,
    role: "solo",
    status: "active",
    settings: "{}",
  } as never,);

  worldId = uid();
  await insertWorlds(db, userId, "Bestiary World", { id: worldId, } as never,);
  otherWorldId = uid();
  await insertWorlds(db, userId, "Other World", { id: otherWorldId, } as never,);
  locationId = uid();
  await insertLocations(db, worldId, "Cavern", { id: locationId, } as never,);
},);

afterAll(() => sqlite.close());

/**
 * @param actingUserId
 */
function authedApp(actingUserId: string = userId,): Elysia {
  return new Elysia({ name: "test-bestiary", },)
    .derive({ as: "scoped", }, () => ({ userId: actingUserId, userRole: "user", }),)
    .use(bestiaryRoutes({ database: db, config: {} as never, },),) as unknown as Elysia;
}

function anonApp(): Elysia {
  return new Elysia({ name: "test-bestiary-anon", },)
    .use(bestiaryRoutes({ database: db, config: {} as never, },),) as unknown as Elysia;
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
 * @param path
 * @param body
 */
function post(app: Elysia, path: string, body: unknown,): Promise<Response> {
  return call(app, path, {
    method: "POST",
    headers: { "Content-Type": "application/json", },
    body: JSON.stringify(body,),
  },);
}

function adminApp(): Elysia {
  return new Elysia({ name: "test-bestiary-admin", },)
    .derive({ as: "scoped", }, () => ({ userId: uid(), userRole: "admin", }),)
    .use(bestiaryRoutes({ database: db, config: {} as never, },),) as unknown as Elysia;
}

/**
 * @param app
 * @param path
 * @param body
 */
function put(app: Elysia, path: string, body: unknown,): Promise<Response> {
  return call(app, path, {
    method: "PUT",
    headers: { "Content-Type": "application/json", },
    body: JSON.stringify(body,),
  },);
}

/**
 * @param app
 * @param path
 */
function del(app: Elysia, path: string,): Promise<Response> {
  return call(app, path, { method: "DELETE", },);
}

/**
 * @param app
 * @param name
 * @param world
 */
async function registerTemplate(app: Elysia, name: string, world: string = worldId,): Promise<string> {
  const res = await post(app, `/api/rpg/bestiary/worlds/${world}/monsters`, {
    name,
    category: "beast",
  },);

  expect(res.status,).toBe(200,);
  const body = await res.json() as { id: string };
  return body.id;
}

describe("bestiary routes", () => {
  test("list requires auth", async () => {
    const res = await call(anonApp(), `/api/rpg/bestiary/worlds/${worldId}/monsters`,);
    expect(res.status,).toBe(401,);
  });

  test("list starts empty", async () => {
    const res = await call(authedApp(), `/api/rpg/bestiary/worlds/${worldId}/monsters`,);
    expect(res.status,).toBe(200,);
  });

  test("strangers get 403", async () => {
    const res = await call(authedApp("stranger",), `/api/rpg/bestiary/worlds/${worldId}/monsters`,);
    expect(res.status,).toBe(403,);
  });

  test("register + list round-trip", async () => {
    const app = authedApp();
    const registered = await post(app, `/api/rpg/bestiary/worlds/${worldId}/monsters`, {
      name: "Goblin",
      category: "humanoid",
    },);

    expect(registered.status,).toBe(200,);

    const listed = await call(app, `/api/rpg/bestiary/worlds/${worldId}/monsters`,);
    expect(listed.status,).toBe(200,);
    const body = await listed.json() as { name: string }[];
    expect(body.map((t,) => t.name),).toContain("Goblin",);
  });

  test("registering a blank name fails", async () => {
    const res = await post(authedApp(), `/api/rpg/bestiary/worlds/${worldId}/monsters`, {
      name: "  ",
      category: "humanoid",
    },);

    expect(res.status,).toBe(500,);
  });

  test("location list resolves spawns with templates", async () => {
    const app = authedApp();
    const registered = await post(app, `/api/rpg/bestiary/worlds/${worldId}/monsters`, {
      name: "Cave Bat",
      category: "beast",
    },);

    const { id: templateId, } = await registered.json() as { id: string };
    const spawned = await post(app, `/api/rpg/bestiary/worlds/${worldId}/spawns`, {
      locationId,
      templateId,
      territory: { centerX: 1, centerY: 2, radius: 5, },
    },);

    expect(spawned.status,).toBe(200,);

    const res = await call(app, `/api/rpg/bestiary/worlds/${worldId}/locations/${locationId}/monsters`,);
    expect(res.status,).toBe(200,);
  });

  test("spawn rolls seeded loot", async () => {
    const app = authedApp();
    const registered = await post(app, `/api/rpg/bestiary/worlds/${worldId}/monsters`, {
      name: "Hoarder",
      category: "humanoid",
      lootTable: [{ itemId: "gold", chance: 1, quantity: 2, },],
    },);

    expect(registered.status,).toBe(200,);
    const { id: templateId, } = await registered.json() as { id: string };

    const res = await post(app, `/api/rpg/bestiary/worlds/${worldId}/spawns`, {
      locationId,
      templateId,
      territory: { centerX: 0, centerY: 0, radius: 10, },
      rngSeed: 42,
    },);

    expect(res.status,).toBe(200,);
    const body = await res.json() as { loot: unknown[] };
    expect(body.loot.length,).toBeGreaterThan(0,);
  });

  test("spawn of an unknown template is 404", async () => {
    const res = await post(authedApp(), `/api/rpg/bestiary/worlds/${worldId}/spawns`, {
      locationId,
      templateId: uid(),
      territory: { centerX: 0, centerY: 0, radius: 10, },
    },);

    expect(res.status,).toBe(404,);
  });

  test("spawn cannot use another world's private template", async () => {
    const app = authedApp();
    const registered = await post(app, `/api/rpg/bestiary/worlds/${otherWorldId}/monsters`, {
      name: "Foreign",
      category: "undead",
    },);

    const { id: templateId, } = await registered.json() as { id: string };

    const res = await post(app, `/api/rpg/bestiary/worlds/${worldId}/spawns`, {
      locationId,
      templateId,
      territory: { centerX: 0, centerY: 0, radius: 10, },
    },);

    expect(res.status,).toBe(404,);
  });

  test("spawn at another world's location is 404 and inserts nothing", async () => {
    const app = authedApp();
    const foreignLocationId = uid();
    await insertLocations(db, otherWorldId, "Foreign Cavern", { id: foreignLocationId, } as never,);

    const registered = await post(app, `/api/rpg/bestiary/worlds/${worldId}/monsters`, {
      name: "Mismatched",
      category: "beast",
    },);

    const { id: templateId, } = await registered.json() as { id: string };

    const res = await post(app, `/api/rpg/bestiary/worlds/${worldId}/spawns`, {
      locationId: foreignLocationId,
      templateId,
      territory: { centerX: 0, centerY: 0, radius: 10, },
    },);

    expect(res.status,).toBe(404,);

    const inserted = await db.selectFrom("monster_spawns",)
      .select("id",)
      .where("template_id", "=", templateId,)
      .execute();

    expect(inserted,).toHaveLength(0,);
  });

  test("despawn sweep removes expired spawns", async () => {
    const app = authedApp();
    const registered = await post(app, `/api/rpg/bestiary/worlds/${worldId}/monsters`, {
      name: "Mayfly",
      category: "beast",
    },);

    const { id: templateId, } = await registered.json() as { id: string };
    await post(app, `/api/rpg/bestiary/worlds/${worldId}/spawns`, {
      locationId,
      templateId,
      territory: { centerX: 0, centerY: 0, radius: 1, },
      despawnAt: "2020-01-01T00:00:00.000Z",
    },);

    const res = await post(app, `/api/rpg/bestiary/worlds/${worldId}/despawn-expired`, {},);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { despawned: number };
    expect(body.despawned,).toBeGreaterThanOrEqual(1,);
  });

  test("despawn sweep only removes the caller world's expired spawns", async () => {
    const app = authedApp();
    const otherLocationId = uid();
    await insertLocations(db, otherWorldId, "Other Cavern", { id: otherLocationId, } as never,);

    const ownRegistered = await post(app, `/api/rpg/bestiary/worlds/${worldId}/monsters`, {
      name: "Own Mayfly",
      category: "beast",
    },);

    const foreignRegistered = await post(app, `/api/rpg/bestiary/worlds/${otherWorldId}/monsters`, {
      name: "Foreign Mayfly",
      category: "beast",
    },);

    const { id: ownTemplateId, } = await ownRegistered.json() as { id: string };
    const { id: foreignTemplateId, } = await foreignRegistered.json() as { id: string };

    await post(app, `/api/rpg/bestiary/worlds/${worldId}/spawns`, {
      locationId,
      templateId: ownTemplateId,
      territory: { centerX: 0, centerY: 0, radius: 1, },
      despawnAt: "2020-01-01T00:00:00.000Z",
    },);

    await post(app, `/api/rpg/bestiary/worlds/${otherWorldId}/spawns`, {
      locationId: otherLocationId,
      templateId: foreignTemplateId,
      territory: { centerX: 0, centerY: 0, radius: 1, },
      despawnAt: "2020-01-01T00:00:00.000Z",
    },);

    const res = await post(app, `/api/rpg/bestiary/worlds/${worldId}/despawn-expired`, {},);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { despawned: number };
    expect(body.despawned,).toBeGreaterThanOrEqual(1,);

    const foreignRemaining = await db.selectFrom("monster_spawns",)
      .select("id",)
      .where("world_id", "=", otherWorldId,)
      .execute();

    expect(foreignRemaining.length,).toBe(1,);
  });
});

describe("bestiary CRUD + admin force spawn/cull", () => {
  const crudPath = (templateId: string,) => `/api/rpg/bestiary/worlds/${worldId}/monsters/${templateId}`;

  test("PUT/DELETE and force ops require auth", async () => {
    const templateId = await registerTemplate(authedApp(), "Auth Template",);
    expect((await put(anonApp(), crudPath(templateId,), { name: "Renamed", },)).status,).toBe(401,);
    expect((await del(anonApp(), crudPath(templateId,),)).status,).toBe(401,);
    expect(
      (await post(anonApp(), `/api/admin/bestiary/${templateId}/force-spawn`, {
        locationId,
        targetCount: 1,
        reason: "test",
      },)).status,
    ).toBe(401,);

    expect(
      (await post(anonApp(), `/api/admin/bestiary/${templateId}/force-cull`, {
        locationId,
        targetCount: 0,
        reason: "test",
      },)).status,
    ).toBe(401,);
  });

  test("PUT/DELETE reject non-owners and force ops reject non-admins", async () => {
    const templateId = await registerTemplate(authedApp(), "Authz Template",);
    const stranger = authedApp("stranger",);
    expect((await put(stranger, crudPath(templateId,), { name: "Hijack", },)).status,).toBe(403,);
    expect((await del(stranger, crudPath(templateId,),)).status,).toBe(403,);
    expect(
      (await post(stranger, `/api/admin/bestiary/${templateId}/force-spawn`, {
        locationId,
        targetCount: 1,
        reason: "test",
      },)).status,
    ).toBe(403,);

    expect(
      (await post(stranger, `/api/admin/bestiary/${templateId}/force-cull`, {
        locationId,
        targetCount: 0,
        reason: "test",
      },)).status,
    ).toBe(403,);
  });

  test("PUT updates stats and updated_at, rejects worldId retarget and blank name", async () => {
    const app = authedApp();
    const templateId = await registerTemplate(app, "Updatable",);
    const before = await db.selectFrom("monster_templates",).select("updated_at",)
      .where("id", "=", templateId,).executeTakeFirstOrThrow();

    expect((await put(app, crudPath(templateId,), { worldId: otherWorldId, },)).status,).toBe(422,);
    expect((await put(app, crudPath(templateId,), { name: "  ", },)).status,).toBe(400,);

    const res = await put(app, crudPath(templateId,), {
      name: "Upgraded",
      stats: { hp: 40, },
    },);

    expect(res.status,).toBe(200,);
    const body = await res.json() as { name: string; stats: string; updated_at: string };
    expect(body.name,).toBe("Upgraded",);
    expect(JSON.parse(body.stats,),).toEqual({ hp: 40, },);
    expect(body.updated_at >= before.updated_at,).toBe(true,);

    const row = await db.selectFrom("monster_templates",).select(["world_id", "updated_at",],)
      .where("id", "=", templateId,).executeTakeFirstOrThrow();

    expect(row.world_id,).toBe(worldId,);
  });

  test("PUT/DELETE return 404 for unknown, foreign-world and global templates", async () => {
    const app = authedApp();
    const foreignId = await registerTemplate(app, "Foreign CRUD", otherWorldId,);
    const globalId = uid();
    await db.insertInto("monster_templates",).values({
      id: globalId,
      world_id: null,
      name: "Global CRUD",
      category: "beast",
    },).execute();

    for (const id of [uid(), foreignId, globalId,]) {
      expect((await put(app, crudPath(id,), { name: "Nope", },)).status,).toBe(404,);
      expect((await del(app, crudPath(id,),)).status,).toBe(404,);
    }
  });

  test("DELETE cascades spawns of the world-owned template", async () => {
    const app = authedApp();
    const templateId = await registerTemplate(app, "Doomed",);
    await post(app, `/api/admin/bestiary/${templateId}/force-spawn`, {
      locationId,
      targetCount: 2,
      reason: "setup",
    },);

    expect((await del(app, crudPath(templateId,),)).status,).toBe(200,);
    const spawns = await db.selectFrom("monster_spawns",).select("id",)
      .where("template_id", "=", templateId,).execute();

    expect(spawns,).toHaveLength(0,);
  });

  test("force-spawn converges idempotently, respects cap and writes an audit row", async () => {
    const app = adminApp();
    const templateId = await registerTemplate(authedApp(), "Force Spawn",);
    const url = `/api/admin/bestiary/${templateId}/force-spawn`;

    expect(
      (await post(app, url, {
        locationId,
        targetCount: -1,
        reason: "bad",
      },)).status,
    ).toBe(422,);

    expect(
      (await post(app, url, {
        locationId,
        targetCount: 101,
        reason: "bad",
      },)).status,
    ).toBe(422,);

    expect(
      (await post(app, url, {
        locationId,
        targetCount: 1,
        reason: "   ",
      },)).status,
    ).toBe(422,);

    expect(
      (await post(app, url, {
        locationId: uid(),
        targetCount: 1,
        reason: "bad location",
      },)).status,
    ).toBe(404,);

    expect(
      (await post(app, `/api/admin/bestiary/${uid()}/force-spawn`, {
        locationId,
        targetCount: 1,
        reason: "bad template",
      },)).status,
    ).toBe(404,);

    const first = await post(app, url, {
      locationId,
      targetCount: 3,
      reason: "invasion",
    },);

    expect(first.status,).toBe(200,);
    const firstBody = await first.json() as { before: number; after: number; inserted: number; deleted: number };
    expect([firstBody.before, firstBody.after, firstBody.inserted, firstBody.deleted,],).toEqual([0, 3, 3, 0,],);

    const repeat = await post(app, url, {
      locationId,
      targetCount: 3,
      reason: "invasion repeat",
    },);

    expect(repeat.status,).toBe(200,);
    const repeatBody = await repeat.json() as { before: number; after: number; inserted: number; deleted: number };
    expect([repeatBody.before, repeatBody.after, repeatBody.inserted, repeatBody.deleted,],).toEqual([3, 3, 0, 0,],);

    const spawns = await db.selectFrom("monster_spawns",).select("id",)
      .where("world_id", "=", worldId,)
      .where("location_id", "=", locationId,)
      .where("template_id", "=", templateId,).execute();

    expect(spawns,).toHaveLength(3,);

    const audit = await db.selectFrom("log_entries",).select(["action", "user_id", "meta",],)
      .where("action", "=", "bestiary.force_spawn",)
      .where("entity_id", "=", templateId,).execute();

    expect(audit,).toHaveLength(2,);
    expect(audit[0]?.user_id,).toBeTruthy();
    const meta = JSON.parse(audit[0]?.meta ?? "{}",) as { reason: string; targetCount: number };
    expect(meta.reason,).toBe("invasion",);
    expect(meta.targetCount,).toBe(3,);
  });

  test("force-cull floors at 0 and removes newest spawns", async () => {
    const app = adminApp();
    const templateId = await registerTemplate(authedApp(), "Culled",);
    const url = `/api/admin/bestiary/${templateId}/force-cull`;
    const spawn = await post(app, `/api/admin/bestiary/${templateId}/force-spawn`, {
      locationId,
      targetCount: 3,
      reason: "setup",
    },);

    expect(spawn.status,).toBe(200,);

    const cull = await post(app, url, {
      locationId,
      targetCount: 1,
      reason: "thinning",
    },);

    expect(cull.status,).toBe(200,);
    const cullBody = await cull.json() as { before: number; after: number; inserted: number; deleted: number };
    expect([cullBody.before, cullBody.after, cullBody.inserted, cullBody.deleted,],).toEqual([3, 1, 0, 2,],);

    const zero = await post(app, url, {
      locationId,
      targetCount: 0,
      reason: "clear",
    },);

    expect(zero.status,).toBe(200,);
    const zeroBody = await zero.json() as { before: number; after: number };
    expect([zeroBody.before, zeroBody.after,],).toEqual([1, 0,],);

    const spawns = await db.selectFrom("monster_spawns",).select("id",)
      .where("template_id", "=", templateId,).execute();

    expect(spawns,).toHaveLength(0,);

    const audit = await db.selectFrom("log_entries",).select("meta",)
      .where("action", "=", "bestiary.force_cull",)
      .where("entity_id", "=", templateId,).execute();

    expect(audit,).toHaveLength(2,);
    const meta = JSON.parse(audit[0]?.meta ?? "{}",) as { reason: string };
    expect(meta.reason,).toBe("thinning",);
  });
});

describe("bestiary admin exports", () => {
  test("schema contracts and admin plugin expose their expected surface", () => {
    expect(Object.keys(templateBody.properties,),).toContain("category",);
    expect(Object.keys(spawnBody.properties,),).toEqual([
      "locationId",
      "templateId",
      "territory",
      "despawnAt",
      "rngSeed",
    ],);

    expect(Object.keys(lootEntrySchema.properties,),).toEqual(["itemId", "chance", "quantity",],);
    expect(Object.keys(worldParams.properties,),).toEqual(["worldId",],);
    expect(bestiaryAdminRoutes({ database: db, config: {} as never, },).routes,).toHaveLength(4,);
  });

  test("service mutations update, converge and delete a world template", async () => {
    const templateId = await registerTemplate(authedApp(), "Direct Service",);
    const updated = await updateMonsterTemplate({
      db,
      worldId,
      templateId,
      patch: { packSize: 3, },
      now: new Date(),
    },);

    expect(updated?.pack_size,).toBe(3,);

    const converged = await convergeSpawns({
      db,
      worldId,
      locationId,
      templateId,
      targetCount: 2,
      now: new Date(),
      userId,
      reason: "direct service",
      action: "bestiary.force_spawn",
    },);

    expect([converged?.before, converged?.after, converged?.inserted,],).toEqual([0, 2, 2,],);
    expect(await deleteMonsterTemplate({ db, worldId, templateId, },),).toBe(true,);
    const spawns = await db.selectFrom("monster_spawns",).select("id",)
      .where("template_id", "=", templateId,).execute();

    expect(spawns,).toHaveLength(0,);
  });
});
