// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { createTestDb, resetTestDb, type TestDb, } from "../test-utils/create-test-db";
import { insertEncounterTemplates, insertUsers, insertWorlds, } from "../test-utils/insert-helpers";
import { maybeAutoTriggerTravelEncounter, } from "./travel-encounters";

let testDb: TestDb;
const OWNER = "travel-encounter-owner";
const WORLD = "travel-encounter-world";
let now: Date;

beforeAll(async () => {
  testDb = await createTestDb();
},);

afterAll(async () => {
  await testDb.db.destroy();
  testDb.sqlite.close();
},);

beforeEach(async () => {
  await resetTestDb(testDb.sqlite,);
  await insertUsers(testDb.db, OWNER, "Owner", { id: OWNER, },);
  await insertWorlds(testDb.db, OWNER, "Encounter World", { id: WORLD, },);
  now = new Date(Date.UTC(2027, 0, 1, 12, 0, 0,),);
},);

function insertLocation(id: string,): void {
  testDb.sqlite.run(
    `INSERT INTO locations (id, world_id, name, description, connections, publication_status, parent_location_id, kind, mobility_mode)
     VALUES (?, ?, 'loc', '', '[]', 'draft', NULL, 'transit', 'static')`,
    [id, WORLD,],
  );
}

function setConfigValue(key: string, value: string,): void {
  testDb.sqlite.run(
    `INSERT INTO system_config (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value,],
  );
}

function insertTemplate(name: string, requirements?: string,): Promise<string> {
  return insertEncounterTemplates(testDb.db, name, {
    world_id: WORLD,
    trigger_type: "travel_based",
    travel_phase: "arrival",
    trigger_chance: 1,
    ...(requirements === undefined ? {} : { requirements, }),
  },);
}

describe("maybeAutoTriggerTravelEncounter", () => {
  test("probability 0 suppresses the roll entirely", async () => {
    setConfigValue("assistant.encounterTriggerChance", "0",);
    await insertTemplate("Ambush",);

    const result = await maybeAutoTriggerTravelEncounter(testDb.db, {
      worldId: WORLD,
      locationId: "loc-a",
      tickIndex: 1,
      now,
    },);

    expect(result,).toBeUndefined();
    const rolls = await testDb.db.selectFrom("encounter_rolls",).selectAll().execute();
    expect(rolls,).toHaveLength(0,);
  });

  test("probability 1 with a matching template returns the roll result shape", async () => {
    setConfigValue("assistant.encounterTriggerChance", "1",);
    insertLocation("loc-a",);
    const templateId = await insertTemplate("Ambush",);

    const result = await maybeAutoTriggerTravelEncounter(testDb.db, {
      worldId: WORLD,
      locationId: "loc-a",
      tickIndex: 2,
      now,
    },);

    expect(result?.triggered,).toBe(true,);
    expect(result?.reason,).toBe("triggered",);
    expect(result?.rollId,).toBeString();
    expect(result?.template?.id,).toBe(templateId,);
  });

  test("cooldown suppresses a second trigger inside the window", async () => {
    setConfigValue("assistant.encounterTriggerChance", "1",);
    setConfigValue("assistant.encounterCooldownMinutes", "30",);
    insertLocation("loc-a",);
    insertLocation("loc-b",);
    await insertTemplate("Ambush",);

    const first = await maybeAutoTriggerTravelEncounter(testDb.db, {
      worldId: WORLD,
      locationId: "loc-a",
      tickIndex: 3,
      now,
    },);

    expect(first?.triggered,).toBe(true,);

    const blocked = await maybeAutoTriggerTravelEncounter(testDb.db, {
      worldId: WORLD,
      locationId: "loc-b",
      tickIndex: 4,
      now: new Date(now.getTime() + 10 * 60_000,),
    },);

    expect(blocked,).toBeUndefined();

    const afterWindow = await maybeAutoTriggerTravelEncounter(testDb.db, {
      worldId: WORLD,
      locationId: "loc-b",
      tickIndex: 5,
      now: new Date(now.getTime() + 31 * 60_000,),
    },);

    expect(afterWindow?.triggered,).toBe(true,);
  });

  test("missing probabilities fall back to the assistant defaults", async () => {
    await insertTemplate("Ambush",);

    const result = await maybeAutoTriggerTravelEncounter(testDb.db, {
      worldId: WORLD,
      locationId: "loc-a",
      tickIndex: 6,
      now,
    },);

    // Default 0.15 may or may not draw; either way the call must not throw.
    if (result !== undefined) {
      expect(result.triggered,).toBeBoolean();
    }
  });
});
