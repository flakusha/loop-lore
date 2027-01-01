// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { seedChatSetupTemplates, } from "../../chat/service";
import type { Config, } from "../../config/schema";
import { LOCATION_DEPTH_LIMIT, } from "../../db/enums-story/world";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertLocations, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { locationRoutes, } from "./locations-routes";
import type { HandleOpts, } from "./types";

const BASE = "http://localhost";

/**
 * @param db
 * @param userId
 * @param userRole
 */
function appWithAuth(db: Kysely<DB>, userId: string | null, userRole: string | null,) {
  return new Elysia({ name: "test-worlds-locations-crud", },)
    .derive(() => ({ userId, userRole, }))
    .use(locationRoutes({ database: db, config: {} as Config, } as HandleOpts,),);
}

describe("locationRoutes — create/get/update", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let ownerId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
    await seedChatSetupTemplates(db,);

    ownerId = uid();
    await db
      .insertInto("users",)
      .values({
        id: ownerId,
        username: `user-${ownerId}`,
        display_name: "Owner",
        role: "solo",
        status: "active",
        settings: "{}",
      },)
      .execute();

    await db
      .insertInto("actors",)
      .values({
        id: ownerId,
        actor_type: "user",
        display_name: "Owner",
        user_id: ownerId,
        owner_id: ownerId,
        agent_type: "none",
        settings: "{}",
        row_version: 0,
        visibility: "private",
        import_spec: "{}",
      },)
      .execute();
  },);

  afterAll(async () => {
    sqlite.close();
  },);

  test("POST without a name is rejected with 400", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Nameless World", { id: worldId, } as never,);

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ description: "no name", },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("POST creates a location with its chat and GET round-trips it", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Tavern World", { id: worldId, } as never,);

    const created = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "Tavern", description: "Cozy", },),
      },),
    );

    expect(created.status,).toBe(201,);
    const { id: locId, } = (await created.json()) as { id: string };

    const fetched = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${locId}`,),
    );

    expect(fetched.status,).toBe(200,);
    const body = (await fetched.json()) as { name: string; description: string };
    expect(body.name,).toBe("Tavern",);
    expect(body.description,).toBe("Cozy",);
  });

  test("GET on a missing location returns 404", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Empty World", { id: worldId, } as never,);

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${uid()}`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("PUT on a missing location returns 404", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Missing Update World", { id: worldId, } as never,);
    const locId = uid();

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${locId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "Ghost", },),
      },),
    );

    expect(res.status,).toBe(404,);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.error,).toBe("Location not found",);
    expect(body.code,).toBe("NOT_FOUND",);

    const row = await db
      .selectFrom("locations",)
      .select("id",)
      .where("id", "=", locId,)
      .executeTakeFirst();

    expect(row,).toBeUndefined();
  });

  test("GET does not leak locations from another world", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldA = uid();
    const worldB = uid();
    await insertWorlds(db, ownerId, "World A", { id: worldA, } as never,);
    await insertWorlds(db, ownerId, "World B", { id: worldB, } as never,);
    const locId = uid();
    await insertLocations(db, worldA, "Hidden Cove", { id: locId, } as never,);

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldB}/locations/${locId}`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("PUT ignores a forged client path (trigger-materialized value wins)", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Forged Path World", { id: worldId, } as never,);
    const parentId = uid();
    const locId = uid();
    await insertLocations(db, worldId, "Parent", { id: parentId, } as never,);
    await insertLocations(db, worldId, "Child", { id: locId, parent_location_id: parentId, } as never,);

    const before = await db
      .selectFrom("locations",)
      .select("path",)
      .where("id", "=", locId,)
      .executeTakeFirst();

    expect(before?.path,).toBeTruthy();

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${locId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "X", path: "/forged/path/", },),
      },),
    );

    expect(res.status,).toBe(200,);

    const row = await db
      .selectFrom("locations",)
      .select("path",)
      .where("id", "=", locId,)
      .executeTakeFirst();

    expect(row?.path,).toBe(before?.path,);
    expect(row?.path,).not.toBe("/forged/path/",);
  });

  test("POST beyond LOCATION_DEPTH_LIMIT is rejected with 400", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Deep World", { id: worldId, } as never,);

    // Build the deepest legal chain via HTTP creates: levels 1..LIMIT.
    let parentId: string | null = null;
    for (let level = 1; level <= LOCATION_DEPTH_LIMIT; level++) {
      const created = await app.handle(
        new Request(`${BASE}/api/worlds/${worldId}/locations`, {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify(
            parentId ? { name: `Level ${level}`, parentLocationId: parentId, } : { name: `Level ${level}`, },
          ),
        },),
      );

      expect(created.status,).toBe(201,);
      const { id, } = (await created.json()) as { id: string };
      parentId = id;
    }

    // The 13th level is one past the ceiling.
    const tooDeep = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "Too Deep", parentLocationId: parentId, },),
      },),
    );

    expect(tooDeep.status,).toBe(400,);
    const err = (await tooDeep.json()) as { error?: string; message?: string };
    const detail = String(err.error ?? err.message ?? "",);
    expect(detail,).toContain("depth",);
  });

  test("PUT renames the location and persists", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Rename World", { id: worldId, } as never,);
    const locId = uid();
    await insertLocations(db, worldId, "Old Name", { id: locId, } as never,);

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${locId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "New Name", description: "Updated", },),
      },),
    );

    expect(res.status,).toBe(200,);

    const row = await db
      .selectFrom("locations",)
      .select(["name", "description",],)
      .where("id", "=", locId,)
      .executeTakeFirst();

    expect(row?.name,).toBe("New Name",);
    expect(row?.description,).toBe("Updated",);
  });

  test("PUT with non-string connections is rejected with 400", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Conn World", { id: worldId, } as never,);
    const locId = uid();
    await insertLocations(db, worldId, "Crossroads", { id: locId, } as never,);

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${locId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ connections: [123,], },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("PUT failing connections validation leaves the location subtree unchanged", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Atomic Reparent World", { id: worldId, } as never,);
    const oldParentId = uid();
    const newParentId = uid();
    const movedId = uid();
    const childId = uid();
    await insertLocations(db, worldId, "Old Parent", { id: oldParentId, } as never,);
    await insertLocations(db, worldId, "New Parent", { id: newParentId, } as never,);
    await insertLocations(db, worldId, "Moved", { id: movedId, parent_location_id: oldParentId, } as never,);
    await insertLocations(db, worldId, "Nested Child", { id: childId, parent_location_id: movedId, } as never,);

    const rows = () =>
      db
        .selectFrom("locations",)
        .select(["id", "name", "parent_location_id", "path",],)
        .where("id", "in", [movedId, childId,],)
        .orderBy("id", "asc",)
        .execute();

    const before = await rows();

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${movedId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          name: "Should Not Apply",
          parentLocationId: newParentId,
          connections: [uid(),],
        },),
      },),
    );

    expect(res.status,).toBe(400,);
    expect(await rows(),).toEqual(before,);
  });

  test("PUT with a valid connection persists the JSON link", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Link World", { id: worldId, } as never,);
    const locId = uid();
    const otherId = uid();
    await insertLocations(db, worldId, "Bridge", { id: locId, } as never,);
    await insertLocations(db, worldId, "Forest", { id: otherId, } as never,);

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${locId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ connections: [otherId,], },),
      },),
    );

    expect(res.status,).toBe(200,);

    const row = await db
      .selectFrom("locations",)
      .select("connections",)
      .where("id", "=", locId,)
      .executeTakeFirst();

    expect(row?.connections,).toBe(JSON.stringify([otherId,],),);
  });

  test("PUT self-parent is rejected with 400", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Self Parent World", { id: worldId, } as never,);
    const locId = uid();
    await insertLocations(db, worldId, "Lone Hill", { id: locId, } as never,);

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${locId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ parentLocationId: locId, },),
      },),
    );

    expect(res.status,).toBe(400,);
    const row = await db
      .selectFrom("locations",)
      .select("parent_location_id",)
      .where("id", "=", locId,)
      .executeTakeFirst();

    expect(row?.parent_location_id,).toBeNull();
  });

  test("PUT creating a 2-node cycle is rejected with 400", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Cycle World", { id: worldId, } as never,);
    const aId = uid();
    const bId = uid();
    await insertLocations(db, worldId, "Root A", { id: aId, } as never,);
    await insertLocations(db, worldId, "Child B", { id: bId, parent_location_id: aId, } as never,);

    // A -> B while B -> A would wedge the recursive-CTE path-rewrite trigger.
    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${aId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ parentLocationId: bId, },),
      },),
    );

    expect(res.status,).toBe(400,);
    const row = await db
      .selectFrom("locations",)
      .select("parent_location_id",)
      .where("id", "=", aId,)
      .executeTakeFirst();

    expect(row?.parent_location_id,).toBeNull();
  });

  test("PUT moving a location under its own descendant is rejected with 400", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Descendant World", { id: worldId, } as never,);
    const aId = uid();
    const bId = uid();
    const cId = uid();
    await insertLocations(db, worldId, "Root A", { id: aId, } as never,);
    await insertLocations(db, worldId, "Child B", { id: bId, parent_location_id: aId, } as never,);
    await insertLocations(db, worldId, "Grandchild C", { id: cId, parent_location_id: bId, } as never,);

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${aId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ parentLocationId: cId, },),
      },),
    );

    expect(res.status,).toBe(400,);
    const row = await db
      .selectFrom("locations",)
      .select("parent_location_id",)
      .where("id", "=", aId,)
      .executeTakeFirst();

    expect(row?.parent_location_id,).toBeNull();
  });

  test("PUT with a nonexistent parent is rejected with 404", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Orphan Parent World", { id: worldId, } as never,);
    const locId = uid();
    await insertLocations(db, worldId, "Crossroads", { id: locId, } as never,);

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${locId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ parentLocationId: uid(), },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("PUT with a parent from another world is rejected with 404", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldA = uid();
    const worldB = uid();
    await insertWorlds(db, ownerId, "World A", { id: worldA, } as never,);
    await insertWorlds(db, ownerId, "World B", { id: worldB, } as never,);
    const locAId = uid();
    const locBId = uid();
    await insertLocations(db, worldA, "Home", { id: locAId, } as never,);
    await insertLocations(db, worldB, "Far Away", { id: locBId, } as never,);

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldA}/locations/${locAId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ parentLocationId: locBId, },),
      },),
    );

    expect(res.status,).toBe(404,);
    const row = await db
      .selectFrom("locations",)
      .select("parent_location_id",)
      .where("id", "=", locAId,)
      .executeTakeFirst();

    expect(row?.parent_location_id,).toBeNull();
  });

  test("PUT reparent on a location from another world is rejected with 404", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldA = uid();
    const worldB = uid();
    await insertWorlds(db, ownerId, "World A", { id: worldA, } as never,);
    await insertWorlds(db, ownerId, "World B", { id: worldB, } as never,);
    const locAId = uid();
    const locBId = uid();
    await insertLocations(db, worldA, "Not Here", { id: locAId, } as never,);
    await insertLocations(db, worldB, "Local Parent", { id: locBId, } as never,);

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldB}/locations/${locAId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ parentLocationId: locBId, },),
      },),
    );

    expect(res.status,).toBe(404,);
    const row = await db
      .selectFrom("locations",)
      .select("parent_location_id",)
      .where("id", "=", locAId,)
      .executeTakeFirst();

    expect(row?.parent_location_id,).toBeNull();
  });

  test("PUT reparents a location under a valid parent", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Move World", { id: worldId, } as never,);
    const aId = uid();
    const bId = uid();
    const cId = uid();
    const dId = uid();
    await insertLocations(db, worldId, "Root A", { id: aId, } as never,);
    await insertLocations(db, worldId, "Root B", { id: bId, } as never,);
    await insertLocations(db, worldId, "Child C", { id: cId, parent_location_id: aId, } as never,);
    await insertLocations(db, worldId, "Grandchild D", { id: dId, parent_location_id: cId, } as never,);

    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${cId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "Moved C", parentLocationId: bId, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const row = await db
      .selectFrom("locations",)
      .select(["name", "parent_location_id", "path",],)
      .where("id", "=", cId,)
      .executeTakeFirst();

    const child = await db
      .selectFrom("locations",)
      .select(["parent_location_id", "path",],)
      .where("id", "=", dId,)
      .executeTakeFirst();

    expect(row?.name,).toBe("Moved C",);
    expect(row?.parent_location_id,).toBe(bId,);
    expect(row?.path,).toBe(`/${bId}/${cId}/`,);
    expect(child?.parent_location_id,).toBe(cId,);
    expect(child?.path,).toBe(`/${bId}/${cId}/${dId}/`,);
  });
});
