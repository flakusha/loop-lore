// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/worlds/fractal-locations-routes.test.ts — the read-side
// navigation endpoints: ancestors, descendants and breadcrumb path.
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { WorldVisibility, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import {
  insertActorLocations,
  insertActors,
  insertLocationEdges,
  insertLocations,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { fractalLocationsRoutes, } from "./fractal-locations-routes";
import type { HandleOpts, } from "./types";

const PREFIX = "/api/v1";

describe("fractalLocationsRoutes — navigation endpoints", () => {
  let db: Kysely<DB>;
  let fixture: Awaited<ReturnType<typeof createTestDb>>;
  let ownerId: string;
  let worldId: string;
  let rootId: string;
  let childId: string;
  let grandchildId: string;
  let foreignUserId: string;
  let ownedActorId: string;
  let foreignActorId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    fixture = await createTestDb();
    db = fixture.db;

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

    worldId = uid();
    await insertWorlds(db, ownerId, "Locations World", {
      id: worldId,
      visibility: WorldVisibility.Private,
    } as never,);

    rootId = await insertLocations(db, worldId, "Root",);
    childId = await insertLocations(db, worldId, "Child", { parent_location_id: rootId, },);
    grandchildId = await insertLocations(db, worldId, "Grandchild", { parent_location_id: childId, },);

    foreignUserId = uid();
    await db
      .insertInto("users",)
      .values({
        id: foreignUserId,
        username: `user-${foreignUserId}`,
        display_name: "Foreign",
        role: "user",
        status: "active",
        settings: "{}",
      },)
      .execute();

    ownedActorId = await insertActors(db, "Owned Actor", { user_id: ownerId, },);
    foreignActorId = await insertActors(db, "Foreign Actor", { user_id: foreignUserId, },);
  },);

  afterAll(async () => {
    await destroyTestDb(fixture,);
  },);

  /** Mount the plugin on the v1 prefix with an injected auth context. */
  function appWithAuth(userId: string | null, userRole: string | null,) {
    return new Elysia({ name: "test-worlds-fractal-locations", },)
      .derive(() => ({ userId, userRole, }))
      .use(
        fractalLocationsRoutes({ database: db, config: {} as Config, } as HandleOpts, PREFIX,),
      );
  }

  function postPosition(actorId: string, userId: string, userRole: string,) {
    return appWithAuth(userId, userRole,).handle(
      new Request(
        `http://localhost${PREFIX}/actors/${actorId}/position`,
        {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify({ physicalLocationId: rootId, spatialLocationId: rootId, },),
        },
      ),
    );
  }

  async function positionRow(actorId: string,) {
    return db.selectFrom("actor_locations",).selectAll().where("actor_id", "=", actorId,).executeTakeFirst();
  }

  function navUrl(nav: "ancestors" | "descendants" | "path", locId: string, world = worldId,): string {
    return `http://localhost${PREFIX}/worlds/${world}/locations/${locId}/${nav}`;
  }

  async function navIds(nav: "ancestors" | "descendants" | "path", locId: string,): Promise<string[]> {
    const res = await appWithAuth(ownerId, "solo",).handle(new Request(navUrl(nav, locId,),),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { data: { id: string }[] };
    return body.data.map((node,) => node.id);
  }

  test("ancestors are root-most first and exclude the location itself", async () => {
    expect(await navIds("ancestors", grandchildId,),).toEqual([rootId, childId,],);
  });

  test("descendants are breadth-first and exclude the location itself", async () => {
    expect(await navIds("descendants", rootId,),).toEqual([childId, grandchildId,],);
  });

  test("path is a root-to-leaf breadcrumb including the location itself", async () => {
    expect(await navIds("path", grandchildId,),).toEqual([rootId, childId, grandchildId,],);
  });

  test("an unknown location in an accessible world returns 404", async () => {
    const res = await appWithAuth(ownerId, "solo",).handle(new Request(navUrl("ancestors", uid(),),),);
    expect(res.status,).toBe(404,);
  });

  test("a location belonging to a different world returns 404", async () => {
    const otherWorld = uid();
    await insertWorlds(db, ownerId, "Other World", { id: otherWorld, visibility: WorldVisibility.Private, } as never,);
    const foreignLoc = await insertLocations(db, otherWorld, "Foreign",);

    const res = await appWithAuth(ownerId, "solo",).handle(
      new Request(navUrl("path", foreignLoc, worldId,),),
    );

    expect(res.status,).toBe(404,);
  });

  test("an anonymous caller cannot read a private world's location graph", async () => {
    const res = await appWithAuth(null, null,).handle(new Request(navUrl("descendants", rootId,),),);
    expect([401, 404,],).toContain(res.status,);
  });

  test("a world owner cannot reposition another user's actor", async () => {
    const res = await postPosition(foreignActorId, ownerId, "user",);
    expect(res.status,).toBe(403,);
    expect(await positionRow(foreignActorId,),).toBeUndefined();
  });

  test("an unknown actor cannot be repositioned", async () => {
    const unknownId = uid();
    const res = await postPosition(unknownId, ownerId, "user",);
    expect(res.status,).toBe(404,);
    expect(await positionRow(unknownId,),).toBeUndefined();
  });

  test("the actor owner can reposition their own actor", async () => {
    const res = await postPosition(ownedActorId, ownerId, "user",);
    expect(res.status,).toBe(200,);
    expect(await positionRow(ownedActorId,),).toBeDefined();
  });

  test("an admin can reposition another user's actor", async () => {
    const res = await postPosition(foreignActorId, ownerId, "admin",);
    expect(res.status,).toBe(200,);
    expect(await positionRow(foreignActorId,),).toBeDefined();
  });
});

describe("fractalLocationsRoutes — actor position validation", () => {
  let db: Kysely<DB>;
  let fixture: Awaited<ReturnType<typeof createTestDb>>;
  let ownerId: string;
  let worldId: string;
  let a: string;
  let b: string;
  let detached: string;
  let gated: string;
  let foreign: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    fixture = await createTestDb();
    db = fixture.db;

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

    worldId = uid();
    await insertWorlds(db, ownerId, "Position World", {
      id: worldId,
      visibility: WorldVisibility.Private,
    } as never,);

    const otherWorldId = uid();
    await insertWorlds(db, ownerId, "Other World", {
      id: otherWorldId,
      visibility: WorldVisibility.Private,
    } as never,);

    a = await insertLocations(db, worldId, "A",);
    b = await insertLocations(db, worldId, "B",);
    detached = await insertLocations(db, worldId, "Detached",);
    gated = await insertLocations(db, worldId, "Gated",);
    foreign = await insertLocations(db, otherWorldId, "Foreign",);

    await insertLocationEdges(db, worldId, a, b, { mode: "walk", },);
    await insertLocationEdges(db, worldId, a, gated, { mode: "walk", requires_discovery: 1, },);
  },);

  afterAll(async () => {
    await destroyTestDb(fixture,);
  },);

  async function makeActor(placedAt: string | null,): Promise<string> {
    const actorId = await insertActors(db, "Position Actor", { user_id: ownerId, owner_id: ownerId, },);
    if (placedAt) {
      await insertActorLocations(db, placedAt, placedAt, { actor_id: actorId, },);
    }

    return actorId;
  }

  async function positionRow(actorId: string,) {
    return db.selectFrom("actor_locations",).selectAll().where("actor_id", "=", actorId,).executeTakeFirst();
  }

  async function postPosition(actorId: string, physicalLocationId: string,): Promise<Response> {
    const app = new Elysia({ name: "test-position-validation", },)
      .derive(() => ({ userId: ownerId, userRole: "solo", }))
      .use(
        fractalLocationsRoutes({ database: db, config: {} as Config, } as HandleOpts, PREFIX,),
      ) as unknown as Elysia;

    return app.handle(
      new Request(`http://localhost${PREFIX}/actors/${actorId}/position`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ physicalLocationId, spatialLocationId: physicalLocationId, },),
      },),
    );
  }

  test("a destination in another world is refused", async () => {
    const actorId = await makeActor(a,);
    const res = await postPosition(actorId, foreign,);

    expect(res.status,).toBe(400,);
    expect((await positionRow(actorId,))?.physical_location_id,).toBe(a,);
  });

  test("a destination no edge reaches is refused", async () => {
    const actorId = await makeActor(a,);
    const res = await postPosition(actorId, detached,);

    expect(res.status,).toBe(400,);
    expect((await positionRow(actorId,))?.physical_location_id,).toBe(a,);
  });

  test("an adjacent hop is accepted", async () => {
    const actorId = await makeActor(a,);
    const res = await postPosition(actorId, b,);

    expect(res.status,).toBe(200,);
    expect((await positionRow(actorId,))?.physical_location_id,).toBe(b,);
  });

  test("the world owner keeps the discovery-latch bypass", async () => {
    const actorId = await makeActor(a,);
    const res = await postPosition(actorId, gated,);

    expect(res.status,).toBe(200,);
    expect((await positionRow(actorId,))?.physical_location_id,).toBe(gated,);
  });

  test("re-setting the same position is idempotent", async () => {
    const actorId = await makeActor(a,);
    const res = await postPosition(actorId, a,);

    expect(res.status,).toBe(200,);
    expect((await positionRow(actorId,))?.physical_location_id,).toBe(a,);
  });

  test("an actor with no position yet can still be placed", async () => {
    const actorId = await makeActor(null,);
    const res = await postPosition(actorId, detached,);

    expect(res.status,).toBe(200,);
    expect((await positionRow(actorId,))?.physical_location_id,).toBe(detached,);
  });
});
