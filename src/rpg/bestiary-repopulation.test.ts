// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the tick-driven bestiary repopulation engine over a real
 * test DB: interval gating, cap enforcement, per-mode behaviour (circadian,
 * seasonal implemented; manual/harvest-regrowth/ecology skipped), skipped
 * counting, determinism, cull race safety and world scoping.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { sql, } from "kysely";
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
} from "../test-utils/insert-helpers";
import type { RepopulationRule, } from "./bestiary-catalog";
import { applyRepopulationTick, } from "./bestiary-repopulation";

const WORLD_ID = "world-repop-a";
const OTHER_WORLD_ID = "world-repop-b";
const OWNER_ID = "user-repop-owner";
const LOC_A = "loc-repop-a";
const LOC_B = "loc-repop-b";
const CAP = 5;

let db: Kysely<DB>;

/** A rule with literal defaults; every test overrides what it cares about. */
function rule(mode: RepopulationRule["mode"], overrides: Partial<RepopulationRule> = {},): RepopulationRule {
  return { mode, interval: 10, cap: CAP, probabilityPerTick: 1, ...overrides, };
}

/** `generation_json` text carrying the rule plus an epic sibling key. */
function genJson(mode: RepopulationRule["mode"], overrides: Partial<RepopulationRule> = {},): string {
  return JSON.stringify({ defaultPopulation: 2, repopulation: rule(mode, overrides,), },);
}

async function populationCount(locationId: string, speciesId: string,): Promise<number> {
  const row = await db
    .selectFrom("location_population",)
    .select("count",)
    .where("location_id", "=", locationId,)
    .where("species_id", "=", speciesId,)
    .executeTakeFirstOrThrow();

  return row.count;
}

async function seedWorld(
  targetWorldId: string,
  targetLocationId: string,
  speciesName: string,
  generation: string | null,
  popOpts: { count?: number; last_spawn_tick?: number | null } = {},
): Promise<string> {
  const speciesId = await insertBestiaryEntries(db, targetWorldId, "fauna", speciesName, {
    generation_json: generation,
  },);

  await insertLocationPopulation(db, targetLocationId, speciesId, popOpts as never,);
  return speciesId;
}

async function seedShared(): Promise<void> {
  await insertUsers(db, OWNER_ID.replace("user-", "",), "Owner", { id: OWNER_ID, },);
  await insertWorlds(db, OWNER_ID, "Repop World", { id: WORLD_ID, },);
  await insertWorlds(db, OWNER_ID, "Other Repop World", { id: OTHER_WORLD_ID, },);
  await insertLocations(db, WORLD_ID, "Cavern", { id: LOC_A, },);
  await insertLocations(db, OTHER_WORLD_ID, "Far Cavern", { id: LOC_B, },);
}

beforeEach(async () => {
  createLogger({ level: "error", },);
  ({ db, } = await createTestDb());
  await seedShared();
},);

afterEach(async () => {
  await db.destroy();
},);

describe("applyRepopulationTick", () => {
  test("frozen time: interval 10, probability 1 adds on every due tick and stops at cap", async () => {
    const speciesId = await seedWorld(WORLD_ID, LOC_A, "Wolf", genJson("circadian",), { count: 0, },);

    let last: number = 0;
    for (let tick = 1; tick <= 100; tick++) {
      const result = await applyRepopulationTick(WORLD_ID, tick, db,);
      last = result.changes.length;
    }

    // Due at ticks 1, 11, 21, 31, 41 — five increments reach cap; every
    // later tick is due but capped, so no further change is possible.
    expect(await populationCount(LOC_A, speciesId,),).toBe(CAP,);
    expect(last,).toBe(0,);
  });

  test("cap is respected when starting near the cap", async () => {
    const speciesId = await seedWorld(WORLD_ID, LOC_A, "Bear", genJson("circadian", { interval: 1, },), {
      count: CAP - 1,
    },);

    expect(await applyRepopulationTick(WORLD_ID, 1, db,).then((r,) => r.changes.length),).toBe(1,);
    expect(await populationCount(LOC_A, speciesId,),).toBe(CAP,);
    await applyRepopulationTick(WORLD_ID, 2, db,);
    expect(await populationCount(LOC_A, speciesId,),).toBe(CAP,);
  });

  test("not due before interval ticks have elapsed — no change", async () => {
    const speciesId = await seedWorld(WORLD_ID, LOC_A, "Deer", genJson("circadian",), {
      count: 1,
      last_spawn_tick: 5,
    },);

    const result = await applyRepopulationTick(WORLD_ID, 10, db,);
    expect(result.changes,).toEqual([],);
    expect(await populationCount(LOC_A, speciesId,),).toBe(1,);
  });

  test("manual mode never increments, even when due", async () => {
    const speciesId = await seedWorld(WORLD_ID, LOC_A, "Tame Wolf", genJson("manual", { interval: 1, },), {
      count: 1,
    },);

    const result = await applyRepopulationTick(WORLD_ID, 1, db,);
    expect(result.changes,).toEqual([],);
    expect(result.skipped,).toBe(1,);
    expect(await populationCount(LOC_A, speciesId,),).toBe(1,);
  });

  test("harvest-regrowth and ecology modes are skipped as not yet defined", async () => {
    const harvest = await seedWorld(WORLD_ID, LOC_A, "Wheat Beast", genJson("harvest-regrowth", { interval: 1, },), {
      count: 1,
    },);

    const ecology = await seedWorld(WORLD_ID, LOC_A, "Balance Wolf", genJson("ecology", { interval: 1, },), {
      count: 1,
    },);

    const result = await applyRepopulationTick(WORLD_ID, 1, db,);
    expect(result.changes,).toEqual([],);
    expect(result.skipped,).toBe(2,);
    expect(await populationCount(LOC_A, harvest,),).toBe(1,);
    expect(await populationCount(LOC_A, ecology,),).toBe(1,);
  });

  test("no rule — skipped and counted", async () => {
    const none = await seedWorld(WORLD_ID, LOC_A, "Ruleless", null, { count: 1, },);
    const bareJson = await insertBestiaryEntries(db, WORLD_ID, "fauna", "Other Keys Only", {
      generation_json: JSON.stringify({ defaultPopulation: 3, },),
    },);

    await insertLocationPopulation(db, LOC_A, bareJson, { count: 1, },);

    const result = await applyRepopulationTick(WORLD_ID, 1, db,);
    expect(result.changes,).toEqual([],);
    expect(result.skipped,).toBe(2,);
    expect(await populationCount(LOC_A, none,),).toBe(1,);
  });

  test("seasonal mode is deterministic across identical runs", async () => {
    const outcomes: number[] = [];
    for (let run = 0; run < 2; run++) {
      const fresh = await createTestDb();
      const freshDb = fresh.db;
      await insertUsers(freshDb, OWNER_ID.replace("user-", "",), "Owner", { id: OWNER_ID, },);
      await insertWorlds(freshDb, OWNER_ID, "Repop World", { id: WORLD_ID, },);
      await insertLocations(freshDb, WORLD_ID, "Cavern", { id: LOC_A, },);
      // Fixed ids: the roll seed includes (world, species, location, tick),
      // so every id must match between the two runs.
      const speciesId = await insertBestiaryEntries(freshDb, WORLD_ID, "fauna", "Seasonal Wolf", {
        id: "species-seasonal-wolf",
        generation_json: genJson("seasonal", { interval: 1, probabilityPerTick: 0.5, },),
      },);

      await insertLocationPopulation(freshDb, LOC_A, speciesId, { count: 0, },);
      const result = await applyRepopulationTick(WORLD_ID, 1, freshDb,);
      outcomes.push(result.changes.length,);
      await freshDb.destroy();
    }

    // Same world/species/location/tick seeds → same draw, whatever it is.
    expect(outcomes[0],).toBe(outcomes[1],);
    expect(outcomes[0],).toBeLessThanOrEqual(1,);
  });

  test("a simultaneous cull cannot push the row past cap", async () => {
    const speciesId = await seedWorld(WORLD_ID, LOC_A, "Racy Wolf", genJson("circadian", { interval: 1, },), {
      count: CAP - 1,
    },);

    const [repop, cull,] = await Promise.all([
      applyRepopulationTick(WORLD_ID, 1, db,),
      db.updateTable("location_population",)
        .set({ count: sql`count - 1`, },)
        .where("location_id", "=", LOC_A,)
        .where("species_id", "=", speciesId,)
        .execute(),
    ],);

    expect(cull.length + repop.changes.length,).toBeGreaterThan(0,);

    const final = await populationCount(LOC_A, speciesId,);
    expect(final,).toBeGreaterThanOrEqual(0,);
    expect(final,).toBeLessThanOrEqual(CAP,);
  });

  test("world scoping: ticking world A leaves world B rows untouched", async () => {
    const otherSpecies = await seedWorld(OTHER_WORLD_ID, LOC_B, "Other Wolf", genJson("circadian", { interval: 1, },), {
      count: 2,
    },);

    await seedWorld(WORLD_ID, LOC_A, "Local Wolf", genJson("circadian", { interval: 1, },), { count: 0, },);

    const result = await applyRepopulationTick(WORLD_ID, 1, db,);
    expect(result.changes,).toHaveLength(1,);
    expect(result.changes[0]?.locationId,).toBe(LOC_A,);
    expect(await populationCount(LOC_B, otherSpecies,),).toBe(2,);
  });
});

describe("due-row stamping and result honesty", () => {
  /** The raw `last_spawn_tick` of one population row. */
  async function lastSpawnTick(locationId: string, speciesId: string,): Promise<number | null> {
    const row = await db
      .selectFrom("location_population",)
      .select("last_spawn_tick",)
      .where("location_id", "=", locationId,)
      .where("species_id", "=", speciesId,)
      .executeTakeFirstOrThrow();

    return row.last_spawn_tick;
  }

  test("a row already at cap is stamped without spawning and without re-rolling", async () => {
    const speciesId = await seedWorld(WORLD_ID, LOC_A, "Capped Wolf", genJson("circadian", { interval: 1, },), {
      count: CAP,
    },);

    await applyRepopulationTick(WORLD_ID, 50, db,);
    expect(await populationCount(LOC_A, speciesId,),).toBe(CAP,);
    expect(await lastSpawnTick(LOC_A, speciesId,),).toBe(50,);

    const result = await applyRepopulationTick(WORLD_ID, 51, db,);
    expect(result.changes,).toEqual([],);
    expect(await lastSpawnTick(LOC_A, speciesId,),).toBe(51,);
  });

  test("a row whose count already equals the rule cap reports no change", async () => {
    const speciesId = await seedWorld(
      WORLD_ID,
      LOC_A,
      "Saturated Wolf",
      genJson("circadian", { interval: 1, cap: 3, },),
      {
        count: 3,
        last_spawn_tick: 0,
      },
    );

    const result = await applyRepopulationTick(WORLD_ID, 40, db,);
    expect(result.changes,).toEqual([],);
    expect(await populationCount(LOC_A, speciesId,),).toBe(3,);
    expect(await lastSpawnTick(LOC_A, speciesId,),).toBe(40,);
  });
});
