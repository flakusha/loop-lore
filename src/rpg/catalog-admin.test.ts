// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the catalog admin force spawn/cull service over a real
 * test DB: delta semantics, cap binding, generation/last-tick stamping,
 * audit rows in `log_entries`, and not-found / validation rejection with
 * no audit row on failure.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertBestiaryEntries,
  insertLocationPopulation,
  insertLocations,
  insertUsers,
  insertWorlds,
  insertWorldSimulationState,
} from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import {
  forceCullCatalogEntry,
  forceSpawnCatalogEntry,
  InvalidCatalogAdminCountError,
} from "./catalog-admin";

let db: Kysely<DB>;
let sqlite: Database;
let worldId: string;
let otherWorldId: string;
let locationId: string;
const userId = "admin-force-test";
const reason = "gm request";

const rule = {
  mode: "ecology",
  interval: 1,
  cap: 8,
  probabilityPerTick: 0.5,
};

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, sqlite, } = await createTestDb());
  await insertUsers(db, `user-${userId}`, "Admin", {
    id: userId,
    role: "solo",
    status: "active",
    settings: "{}",
  } as never,);

  worldId = uid();
  await insertWorlds(db, userId, "Force World", { id: worldId, } as never,);
  otherWorldId = uid();
  await insertWorlds(db, userId, "Other World", { id: otherWorldId, } as never,);
  locationId = uid();
  await insertLocations(db, worldId, "Cavern", { id: locationId, } as never,);
  await insertWorldSimulationState(db, new Date().toISOString(), {
    world_id: worldId,
    tick_count: 42,
  },);
},);

afterAll(() => sqlite.close());

/** Options for `worldId` + `locationId`. */
function opts(entryId: string, count: number,) {
  return {
    db,
    worldId,
    entryId,
    locationId,
    count,
    reason,
    userId,
    now: new Date("2026-12-30T00:00:00.000Z",),
  };
}

async function audits(entryId: string,) {
  return await db.selectFrom("log_entries",).selectAll()
    .where("entity_type", "=", "bestiary_entry",)
    .where("entity_id", "=", entryId,)
    .orderBy("timestamp", "asc",).execute();
}

async function pop(entryId: string, location: string = locationId,) {
  return await db.selectFrom("location_population",).selectAll()
    .where("location_id", "=", location,)
    .where("species_id", "=", entryId,)
    .executeTakeFirst();
}

describe("forceSpawnCatalogEntry", () => {
  test("spawning on an empty location creates the row with the requested count", async () => {
    const entryId = await insertBestiaryEntries(db, worldId, "monster", "Spawn Wolf",);
    const result = await forceSpawnCatalogEntry(opts(entryId, 5,),);

    expect(result,).toEqual({
      entryId,
      locationId,
      before: 0,
      after: 5,
      capped: false,
    },);

    const row = await pop(entryId,);
    expect(row?.count,).toBe(5,);
    expect(row?.generation,).toBe(1,);
    expect(row?.last_spawn_tick,).toBe(42,);
    expect(row?.last_death_tick,).toBeNull();
  });

  test("spawn respects the rule cap and reports capped", async () => {
    const entryId = await insertBestiaryEntries(db, worldId, "monster", "Capped Wolf", {
      generation_json: JSON.stringify({ repopulation: rule, },),
    },);

    await insertLocationPopulation(db, locationId, entryId, { count: 6, generation: 2, },);

    const result = await forceSpawnCatalogEntry(opts(entryId, 5,),);
    expect(result,).toEqual({
      entryId,
      locationId,
      before: 6,
      after: 8,
      capped: true,
    },);

    const row = await pop(entryId,);
    expect(row?.count,).toBe(8,);
    expect(row?.generation,).toBe(3,);
  });

  test("spawn with no rule is unbounded", async () => {
    const entryId = await insertBestiaryEntries(db, worldId, "monster", "Uncapped Wolf",);
    const result = await forceSpawnCatalogEntry(opts(entryId, 100,),);
    expect(result?.after,).toBe(100,);
    expect(result?.capped,).toBe(false,);
  });

  test("count 0 is a validation error and writes no row or audit", async () => {
    const entryId = await insertBestiaryEntries(db, worldId, "monster", "Zero Wolf",);
    await expect(forceSpawnCatalogEntry(opts(entryId, 0,),),)
      .rejects.toBeInstanceOf(InvalidCatalogAdminCountError,);

    expect(await pop(entryId,),).toBeUndefined();
    expect(await audits(entryId,),).toHaveLength(0,);
  });

  test("foreign location (world B) is a typed not-found", async () => {
    const entryId = await insertBestiaryEntries(db, worldId, "monster", "World Wolf",);
    const foreign = uid();
    await insertLocations(db, otherWorldId, "Foreign Cave", { id: foreign, } as never,);
    const result = await forceSpawnCatalogEntry({ ...opts(entryId, 3,), locationId: foreign, },);
    expect(result,).toBeNull();
    expect(await audits(entryId,),).toHaveLength(0,);
  });

  test("unknown entry is a typed not-found", async () => {
    const result = await forceSpawnCatalogEntry(opts("no-such-entry", 3,),);
    expect(result,).toBeNull();
  });
});

describe("forceCullCatalogEntry", () => {
  test("cull floors at 0 and stamps last_death_tick without touching generation", async () => {
    const entryId = await insertBestiaryEntries(db, worldId, "fauna", "Cull Deer",);
    await insertLocationPopulation(db, locationId, entryId, { count: 2, generation: 7, },);

    const result = await forceCullCatalogEntry(opts(entryId, 9,),);
    expect(result,).toEqual({
      entryId,
      locationId,
      before: 2,
      after: 0,
      capped: false,
    },);

    const row = await pop(entryId,);
    expect(row?.count,).toBe(0,);
    expect(row?.generation,).toBe(7,);
    expect(row?.last_death_tick,).toBe(42,);
  });

  test("cull with no population row audits but writes no row", async () => {
    const entryId = await insertBestiaryEntries(db, worldId, "fauna", "Ghost Deer",);
    const result = await forceCullCatalogEntry(opts(entryId, 3,),);
    expect(result,).toEqual({
      entryId,
      locationId,
      before: 0,
      after: 0,
      capped: false,
    },);

    expect(await pop(entryId,),).toBeUndefined();
  });
});

describe("audit rows", () => {
  test("each operation writes one log_entries row with module and action", async () => {
    const entryId = await insertBestiaryEntries(db, worldId, "monster", "Audit Wolf",);
    await forceSpawnCatalogEntry(opts(entryId, 2,),);
    await forceCullCatalogEntry(opts(entryId, 1,),);

    const rows = await audits(entryId,);
    expect(rows,).toHaveLength(2,);

    expect(rows[0]?.module,).toBe("rpg-bestiary",);
    expect(rows[0]?.action,).toBe("bestiary.force_spawn",);
    expect(rows[0]?.event_type,).toBe("admin",);
    expect(rows[0]?.entity_type,).toBe("bestiary_entry",);
    expect(rows[0]?.user_id,).toBe(userId,);
    expect(JSON.parse(rows[0]?.meta ?? "{}",),).toMatchObject({
      locationId,
      worldId,
      before: 0,
      after: 2,
      requested: 2,
      reason,
      mode: "force-spawn",
    },);

    expect(rows[1]?.action,).toBe("bestiary.force_cull",);
    expect(JSON.parse(rows[1]?.meta ?? "{}",),).toMatchObject({
      before: 2,
      after: 1,
      mode: "force-cull",
    },);
  });
});
