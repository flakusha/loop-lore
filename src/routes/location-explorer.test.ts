/**
 * Tests for location-explorer routes — explorer tree data + enriched detail.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertLocations,
  insertLocationStates,
  insertWorlds,
} from "../test-utils/insert-helpers";
import { safeJsonStringify, uid, } from "../utils";
import { LOCATION_EXPLORER_MAX, locationExplorerRoutes, } from "./location-explorer";

const USER_ROLE = "solo";

/**
 * @param db
 * @param userId
 * @param userRole
 */
function createApp(db: Kysely<DB>, userId: string | null, userRole: string = USER_ROLE,): Elysia {
  return new Elysia({ name: "test-loc-explorer", },)
    .derive(() => ({ userId, userRole, }))
    .use(locationExplorerRoutes({ database: db, },),) as unknown as Elysia;
}

/**
 * @param db
 * @param userId
 */
async function insertUser(db: Kysely<DB>, userId: string,): Promise<void> {
  await db
    .insertInto("users",)
    .values({
      id: userId,
      username: `explorer-${userId}`,
      display_name: "Explorer User",
      role: "solo",
      status: "active",
      settings: "{}",
    },)
    .execute();

  await db
    .insertInto("actors",)
    .values({
      id: userId,
      actor_type: "user",
      display_name: "Explorer User",
      user_id: userId,
      owner_id: userId,
      agent_type: "none",
      settings: "{}",
      row_version: 0,
      visibility: "private",
      import_spec: "{}",
    },)
    .execute();
}

describe("locationExplorerRoutes", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let userId: string;
  let worldId: string;
  let locTavern: string;
  let locCave: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
    userId = uid();

    await insertUser(db, userId,);
    await insertWorlds(db, userId, "Explorer World", {},);
    worldId = (await db.selectFrom("worlds",).select("id",).where("owner_id", "=", userId,).executeTakeFirst())!.id;
    await insertLocations(db, worldId, "Tavern", { description: "Cozy", },);
    locTavern = (await db.selectFrom("locations",).select("id",).where("name", "=", "Tavern",).executeTakeFirst())!.id;
    await insertLocations(db, worldId, "Cave", { parent_location_id: locTavern, },);
    locCave = (await db.selectFrom("locations",).select("id",).where("name", "=", "Cave",).executeTakeFirst())!.id;
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("location-explorer returns all locations + states for a world", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/v1/worlds/${worldId}/location-explorer`,),);
    expect(res.status,).toBe(200,);
    const locations = (await res.json()).data.locations as { name: string; parent_location_id: string | null }[];
    expect(locations.map((l,) => l.name),).toEqual(expect.arrayContaining(["Tavern", "Cave",],),);
    const cave = locations.find((l,) => l.name === "Cave");
    expect(cave?.parent_location_id,).toBe(locTavern,);
  });

  test("location detail enriches connections + parent + state", async () => {
    const enc = safeJsonStringify([locCave,],);
    if (!enc.ok) { throw enc.error; }
    await db
      .updateTable("locations",)
      .set({ connections: enc.value, },)
      .where("id", "=", locTavern,)
      .execute();

    await insertLocationStates(db, locTavern, worldId, { atmosphere: "warm", description_override: "Lively tavern", },);

    const app = createApp(db, userId,);
    const res = await app.handle(
      new Request(`http://localhost/api/v1/worlds/${worldId}/locations/${locTavern}/details`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()).data;

    expect(body.name,).toBe("Tavern",);
    expect(body.state?.atmosphere,).toBe("warm",);
    expect(body.connections,).toEqual([expect.objectContaining({ id: locCave, name: "Cave", },),],);
    expect(body.parent,).toBeNull();
  });

  test("non-owner cannot read explorer (404)", async () => {
    const other = uid();
    await insertUser(db, other,);
    const app = createApp(db, other, "user",);
    const res = await app.handle(new Request(`http://localhost/api/v1/worlds/${worldId}/location-explorer`,),);
    expect(res.status,).toBe(404,);
  });

  test("unauthenticated request is 401", async () => {
    const app = createApp(db, null,);
    const res = await app.handle(new Request(`http://localhost/api/v1/worlds/${worldId}/location-explorer`,),);
    expect(res.status,).toBe(401,);
  });

  test("foreign-world parent resolves to null", async () => {
    const foreignWorldId = uid();
    await insertWorlds(db, userId, "Foreign World", { id: foreignWorldId, } as never,);
    const foreignParent = uid();
    await insertLocations(db, foreignWorldId, "Foreign Parent", { id: foreignParent, },);

    // The DB trigger rejects cross-world parent updates on new writes; lift it
    // briefly to simulate a legacy row and verify the route's own predicate.
    sqlite.exec("DROP TRIGGER trg_locations_cross_world_parent_on_update",);
    try {
      await db.updateTable("locations",).set({ parent_location_id: foreignParent, },)
        .where("id", "=", locCave,).execute();

      const res = await createApp(db, userId,).handle(
        new Request(`http://localhost/api/v1/worlds/${worldId}/locations/${locCave}/details`,),
      );

      expect(res.status,).toBe(200,);
      expect((await res.json()).data.parent,).toBeNull();
    } finally {
      await db.updateTable("locations",).set({ parent_location_id: locTavern, },)
        .where("id", "=", locCave,).execute();

      sqlite.exec(
        "CREATE TRIGGER trg_locations_cross_world_parent_on_update BEFORE UPDATE OF parent_location_id ON locations " +
          "FOR EACH ROW WHEN NEW.parent_location_id IS NOT NULL AND " +
          "(SELECT world_id FROM locations WHERE id = NEW.parent_location_id) IS NOT NULL AND " +
          "(SELECT world_id FROM locations WHERE id = NEW.parent_location_id) <> NEW.world_id " +
          "BEGIN SELECT RAISE(ABORT, 'cross-world parent rejected'); END",
      );
    }
  });

  test("location-explorer caps locations and states at LOCATION_EXPLORER_MAX", async () => {
    expect(LOCATION_EXPLORER_MAX,).toBe(500,);
    const overflowWorldId = uid();
    await insertWorlds(db, userId, "Overflow World", { id: overflowWorldId, } as never,);
    const locationIds = Array.from({ length: LOCATION_EXPLORER_MAX + 1, }, () => uid(),);
    const stateIds = Array.from({ length: LOCATION_EXPLORER_MAX + 1, }, () => uid(),);
    const locations = locationIds.map((id, index,) => ({
      id,
      world_id: overflowWorldId,
      name: `Overflow ${String(index,).padStart(4, "0",)}`,
    }));

    const states = stateIds.map((id, index,) => ({
      id,
      location_id: locationIds[index]!,
      world_id: overflowWorldId,
    }));

    for (let start = 0; start < locations.length; start += 100) {
      await db.insertInto("locations",).values(locations.slice(start, start + 100,),).execute();
      await db.insertInto("location_states",).values(states.slice(start, start + 100,),).execute();
    }

    const res = await createApp(db, userId,).handle(
      new Request(`http://localhost/api/v1/worlds/${overflowWorldId}/location-explorer`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()).data as { locations: { id: string }[]; states: { id: string }[] };
    expect(body.locations.length,).toBe(LOCATION_EXPLORER_MAX,);
    expect(body.states.length,).toBe(LOCATION_EXPLORER_MAX,);
  });
});
