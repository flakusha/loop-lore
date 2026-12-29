// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the bestiary catalog service over a real test DB:
 * happy paths, world scoping, null-on-missing, invalid-input rejection,
 * and the FK cascade from `bestiary_entries` to `location_population`.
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
} from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import type { BestiaryBehaviour, } from "./bestiary-catalog";
import {
  createCatalogEntry,
  deleteCatalogEntry,
  getCatalogEntry,
  getLocationPopulation,
  InvalidCatalogEntryError,
  listCatalogEntries,
  updateCatalogEntry,
} from "./catalog-entries";

let db: Kysely<DB>;
let sqlite: Database;
let worldId: string;
let otherWorldId: string;
let locationId: string;

const behaviour: BestiaryBehaviour = {
  aggressiveness: 0.5,
  intellect: 0.2,
  friendliness: 0.1,
  diet: "carnivore",
  schedule: "nocturnal",
  territorial: true,
  pack: 3,
};

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, sqlite, } = await createTestDb());
  const userId = uid();
  await insertUsers(db, `user-${userId}`, "Owner", {
    id: userId,
    role: "solo",
    status: "active",
    settings: "{}",
  } as never,);

  worldId = uid();
  await insertWorlds(db, userId, "Catalog World", { id: worldId, } as never,);
  otherWorldId = uid();
  await insertWorlds(db, userId, "Other World", { id: otherWorldId, } as never,);
  locationId = uid();
  await insertLocations(db, worldId, "Cavern", { id: locationId, } as never,);
},);

afterAll(() => sqlite.close());

describe("createCatalogEntry", () => {
  test("stores a valid entry with behaviour and json fields", async () => {
    const entry = await createCatalogEntry({
      db,
      worldId,
      now: new Date("2026-01-01T00:00:00Z",),
      entry: {
        category: "monster",
        name: "Deep Wolf",
        description: "A pale wolf",
        behaviour,
        stats: { hp: 30, },
        xpReward: 25,
        questIds: ["q-1",],
        habitat: { biome: "cave", },
      },
    },);

    expect(entry.world_id,).toBe(worldId,);
    expect(entry.category,).toBe("monster",);
    expect(JSON.parse(entry.behaviour_json!,),).toEqual(behaviour,);
    expect(JSON.parse(entry.stats_json!,),).toEqual({ hp: 30, },);
    expect(JSON.parse(entry.quest_ids_json!,),).toEqual(["q-1",],);
    expect(entry.xp_reward,).toBe(25,);
  });

  test("rejects an invalid category without writing a row", async () => {
    const before = await listCatalogEntries({ db, worldId, },);
    expect(createCatalogEntry({
      db,
      worldId,
      now: new Date(),
      entry: { category: "dragon" as never, name: "Bad", },
    },),).rejects.toThrow(InvalidCatalogEntryError,);

    expect(await listCatalogEntries({ db, worldId, },),).toHaveLength(before.length,);
  });

  test("rejects a malformed behaviour without writing a row", async () => {
    const before = await listCatalogEntries({ db, worldId, },);
    expect(createCatalogEntry({
      db,
      worldId,
      now: new Date(),
      entry: {
        category: "fauna",
        name: "Bad",
        behaviour: { ...behaviour, aggressiveness: 5, } as never,
      },
    },),).rejects.toThrow(InvalidCatalogEntryError,);

    expect(await listCatalogEntries({ db, worldId, },),).toHaveLength(before.length,);
  });
});

describe("listCatalogEntries and world scoping", () => {
  test("an entry from world A is invisible to world B", async () => {
    const created = await createCatalogEntry({
      db,
      worldId,
      now: new Date("2026-01-02T00:00:00Z",),
      entry: { category: "flora", name: "Glow Moss", },
    },);

    expect(await listCatalogEntries({ db, worldId, },),).toContainEqual(
      expect.objectContaining({ id: created.id, },),
    );

    expect(await listCatalogEntries({ db, worldId: otherWorldId, },),).not.toContainEqual(
      expect.objectContaining({ id: created.id, },),
    );
  });
});

describe("getCatalogEntry", () => {
  test("returns a world's own entry and null for a foreign or missing id", async () => {
    const created = await createCatalogEntry({
      db,
      worldId,
      now: new Date("2026-01-03T00:00:00Z",),
      entry: { category: "fauna", name: "Cave Bat", },
    },);

    expect((await getCatalogEntry({ db, worldId, entryId: created.id, },))?.name,).toBe("Cave Bat",);
    expect(await getCatalogEntry({ db, worldId: otherWorldId, entryId: created.id, },),).toBeNull();
    expect(await getCatalogEntry({ db, worldId, entryId: "no-such-entry", },),).toBeNull();
  });
});

describe("updateCatalogEntry", () => {
  test("patches only supplied fields and re-validates behaviour", async () => {
    const created = await createCatalogEntry({
      db,
      worldId,
      now: new Date("2026-01-04T00:00:00Z",),
      entry: { category: "monster", name: "Old Name", description: "old", xpReward: 1, },
    },);

    const updated = await updateCatalogEntry({
      db,
      worldId,
      entryId: created.id,
      now: new Date("2026-01-05T00:00:00Z",),
      patch: { name: "New Name", behaviour, },
    },);

    expect(updated?.name,).toBe("New Name",);
    expect(updated?.description,).toBe("old",);
    expect(updated?.xp_reward,).toBe(1,);
    expect(JSON.parse(updated?.behaviour_json ?? "null",),).toEqual(behaviour,);
    expect(updated?.updated_at,).toBe("2026-01-05T00:00:00.000Z",);

    expect(updateCatalogEntry({
      db,
      worldId,
      entryId: created.id,
      now: new Date(),
      patch: { behaviour: { ...behaviour, pack: 0, } as never, },
    },),).rejects.toThrow(InvalidCatalogEntryError,);

    expect(
      await updateCatalogEntry({
        db,
        worldId: otherWorldId,
        entryId: created.id,
        now: new Date(),
        patch: { name: "Hijack", },
      },),
    ).toBeNull();
  });
});

describe("deleteCatalogEntry cascades population rows", () => {
  test("removes the entry and its location_population rows", async () => {
    const speciesId = await insertBestiaryEntries(db, worldId, "monster", "Cascade Wolf",);
    await insertLocationPopulation(db, locationId, speciesId, { count: 4, },);
    expect(
      await db.selectFrom("location_population",).selectAll()
        .where("species_id", "=", speciesId,).execute(),
    ).toHaveLength(1,);

    expect(await deleteCatalogEntry({ db, worldId, entryId: speciesId, },),).toBe(true,);
    expect(await getCatalogEntry({ db, worldId, entryId: speciesId, },),).toBeNull();
    expect(
      await db.selectFrom("location_population",).selectAll()
        .where("species_id", "=", speciesId,).execute(),
    ).toHaveLength(0,);

    expect(await deleteCatalogEntry({ db, worldId, entryId: speciesId, },),).toBe(false,);
  });
});

describe("getLocationPopulation", () => {
  test("returns rows with their entry for a location in the world", async () => {
    const a = await insertBestiaryEntries(db, worldId, "fauna", "Pop A",);
    const b = await insertBestiaryEntries(db, worldId, "flora", "Pop B",);
    await insertLocationPopulation(db, locationId, a, { count: 2, generation: 1, },);
    await insertLocationPopulation(db, locationId, b, { count: 7, },);

    const population = await getLocationPopulation({ db, worldId, locationId, },);
    expect(population,).toHaveLength(2,);
    const rowA = population.find((row,) => row.species_id === a)!;
    expect(rowA.count,).toBe(2,);
    expect(rowA.generation,).toBe(1,);
    expect(rowA.entry.name,).toBe("Pop A",);
  });

  test("throws for a foreign or unknown location", async () => {
    const foreignLocation = uid();
    await insertLocations(db, otherWorldId, "Foreign", { id: foreignLocation, } as never,);
    expect(getLocationPopulation({ db, worldId, locationId: foreignLocation, },),)
      .rejects.toThrow(/does not belong to world/,);

    expect(getLocationPopulation({ db, worldId, locationId: "no-such-location", },),)
      .rejects.toThrow(/does not belong to world/,);
  });
});

describe("repopulation validation", () => {
  const validGeneration = {
    defaultPopulation: 2,
    repopulation: { mode: "circadian", interval: 10, cap: 5, probabilityPerTick: 0.5, },
  };

  test("create rejects an invalid repopulation rule and writes no row", async () => {
    const before = await listCatalogEntries({ db, worldId, },);
    expect(
      createCatalogEntry({
        db,
        worldId,
        now: new Date("2026-01-01T00:00:00Z",),
        entry: {
          category: "fauna",
          name: "Bad Rule",
          generation: { repopulation: { mode: "circadian", interval: 0, cap: 5, probabilityPerTick: 0.5, }, },
        },
      },),
    ).rejects.toThrow(InvalidCatalogEntryError,);

    expect(
      createCatalogEntry({
        db,
        worldId,
        now: new Date("2026-01-01T00:00:00Z",),
        entry: {
          category: "fauna",
          name: "Partial Rule",
          generation: { repopulation: { mode: "manual", interval: 5, cap: 5, }, },
        },
      },),
    ).rejects.toThrow(InvalidCatalogEntryError,);

    const after = await listCatalogEntries({ db, worldId, },);
    expect(after.length,).toBe(before.length,);
  });

  test("create accepts a valid repopulation rule alongside sibling keys", async () => {
    const entry = await createCatalogEntry({
      db,
      worldId,
      now: new Date("2026-01-01T00:00:00Z",),
      entry: { category: "fauna", name: "Good Rule", generation: validGeneration, },
    },);

    expect(JSON.parse(entry.generation_json ?? "{}",),).toEqual(validGeneration,);
  });

  test("update rejects an invalid repopulation rule and modifies no row", async () => {
    const entry = await createCatalogEntry({
      db,
      worldId,
      now: new Date("2026-01-01T00:00:00Z",),
      entry: { category: "fauna", name: "Stable", generation: validGeneration, },
    },);

    expect(
      updateCatalogEntry({
        db,
        worldId,
        entryId: entry.id,
        now: new Date("2026-01-02T00:00:00Z",),
        patch: { generation: { repopulation: { mode: "lunar", interval: 1, cap: 1, probabilityPerTick: 1, }, }, },
      },),
    ).rejects.toThrow(InvalidCatalogEntryError,);

    const unchanged = await getCatalogEntry({ db, worldId, entryId: entry.id, },);
    expect(JSON.parse(unchanged?.generation_json ?? "{}",),).toEqual(validGeneration,);
  });
});
