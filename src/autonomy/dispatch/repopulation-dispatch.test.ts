// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the `repopulation` dispatch target: it runs the engine on
 * the tick read from `world_simulation_state` (defaulting to 0 unseeded),
 * reports dispatched/skipped per the shared result type, and honours the
 * optional `bypass` flag.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertBestiaryEntries,
  insertLocationPopulation,
  insertLocations,
  insertUsers,
  insertWorlds,
  insertWorldSimulationState,
} from "../../test-utils/insert-helpers";
import type { AutonomyConfig, } from "../config";
import type { AutonomyDispatchContext, } from "../scheduler/types";
import { createRepopulationDispatch, } from "./repopulation-dispatch";

let db: Kysely<DB>;

const T0 = 1_800_000_000_000;
const WORLD_ID = "world-repop-dispatch";
const CHAT_ID = "chat-repop-dispatch";
const LOC = "loc-repop-dispatch";
const OWNER_ID = "user-repop-dispatch";

const CFG: AutonomyConfig = {
  preset: "organic",
  enabled: true,
  tickIntervalMs: 30_000,
  jitterRatio: 0,
  perAgentCap: null,
  perUserCap: 5,
  seed: null,
};

function makeCtx(overrides: Partial<AutonomyDispatchContext> = {},): AutonomyDispatchContext {
  return { db, worldId: WORLD_ID, chatId: CHAT_ID, nowMs: T0, cfg: CFG, rng: () => 0.5, ...overrides, };
}

beforeEach(async () => {
  createLogger({ level: "error", },);
  ({ db, } = await createTestDb());
  await insertUsers(db, "repop-dispatch-owner", "Owner", { id: OWNER_ID, },);
  await insertWorlds(db, OWNER_ID, "Dispatch Repop World", { id: WORLD_ID, },);
  await insertLocations(db, WORLD_ID, "Cavern", { id: LOC, },);
},);

afterEach(async () => {
  await db.destroy();
},);

/** One circadian species due every tick with probability 1. */
async function seedDueSpecies(): Promise<string> {
  const speciesId = await insertBestiaryEntries(db, WORLD_ID, "fauna", "Dispatch Wolf", {
    generation_json: JSON.stringify({
      repopulation: { mode: "circadian", interval: 1, cap: 3, probabilityPerTick: 1, },
    },),
  },);

  await insertLocationPopulation(db, LOC, speciesId, { count: 0, },);
  return speciesId;
}

describe("createRepopulationDispatch", () => {
  test("runs the engine on the tick from readTickIndex", async () => {
    await seedDueSpecies();
    await insertWorldSimulationState(db, "2027-01-01 00:00:00", {
      world_id: WORLD_ID,
      tick_count: 7,
    },);

    const target = createRepopulationDispatch();
    expect(target.name,).toBe("repopulation",);
    expect(await target.run(makeCtx(),),).toEqual({ dispatched: 1, },);

    const row = await db
      .selectFrom("location_population",)
      .selectAll()
      .where("location_id", "=", LOC,)
      .executeTakeFirstOrThrow();

    expect(row.count,).toBe(1,);
    expect(row.last_spawn_tick,).toBe(7,);
  });

  test("an unseeded world defaults the tick to 0 and reports skipped when idle", async () => {
    const target = createRepopulationDispatch();
    expect(await target.run(makeCtx(),),).toEqual({ skipped: "no_repopulation", },);
  });

  test("bypass skips the engine entirely", async () => {
    const speciesId = await seedDueSpecies();
    await insertWorldSimulationState(db, "2027-01-01 00:00:00", {
      world_id: WORLD_ID,
      tick_count: 7,
    },);

    const target = createRepopulationDispatch({ bypass: true, },);
    expect(await target.run(makeCtx(),),).toEqual({ skipped: "repopulation_bypassed", },);

    const row = await db
      .selectFrom("location_population",)
      .selectAll()
      .where("species_id", "=", speciesId,)
      .executeTakeFirstOrThrow();

    expect(row.count,).toBe(0,);
    expect(row.last_spawn_tick,).toBeNull();
  });
});
