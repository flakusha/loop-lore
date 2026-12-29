// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, sql, } from "kysely";

import { createSqliteDialect, setTestDatabase, } from "./index";
import { assertMigrationsNotStale, getMigrationFiles, } from "./migrate";
import { down, up, } from "./migrations/074_bestiary_catalog";

const VALID_BEHAVIOUR = JSON.stringify({
  aggressiveness: 0.7,
  intellect: 0.4,
  friendliness: 0.1,
  diet: "carrion",
  schedule: "nocturnal",
  territorial: true,
  pack: 3,
},);

describe("074_bestiary_catalog", () => {
  let raw: Database;
  let kysely: Kysely<unknown>;

  beforeEach(() => {
    raw = new Database(":memory:",);
    // createSqliteDialect enables PRAGMA foreign_keys = ON, so the cascade
    // assertions below exercise the real constraint behaviour.
    kysely = new Kysely<unknown>({ dialect: createSqliteDialect(raw,), },);
  },);

  afterEach(async () => {
    await kysely.destroy();
    raw.close();
    setTestDatabase(null,);
  },);

  test("tables exist with the ticket column contract and both FKs", async () => {
    const migrations = await getMigrationFiles();
    for (const migration of Object.values(migrations,)) {
      await migration.up(kysely,);
    }

    await expect(assertMigrationsNotStale(kysely, migrations,),).resolves.toBeUndefined();

    const entries = raw.query("PRAGMA table_info('bestiary_entries')",).all() as {
      name: string;
      type: string;
    }[];

    const entryColumns = entries.map((column,) => column.name);
    for (
      const column of [
        "id",
        "world_id",
        "category",
        "name",
        "description",
        "behaviour_json",
        "stats_json",
        "loot_table_id",
        "xp_reward",
        "quest_ids_json",
        "habitat_json",
        "generation_json",
        "created_at",
        "updated_at",
      ]
    ) {
      expect(entryColumns, `bestiary_entries.${column}`,).toContain(column,);
    }

    const population = raw.query("PRAGMA table_info('location_population')",).all() as {
      name: string;
      pk: number;
    }[];

    const populationColumns = population.map((column,) => column.name);
    for (
      const column of [
        "location_id",
        "species_id",
        "count",
        "last_death_tick",
        "last_spawn_tick",
        "generation",
        "ecology_pressure",
      ]
    ) {
      expect(populationColumns, `location_population.${column}`,).toContain(column,);
    }

    // Composite primary key on (location_id, species_id).
    const pkColumns = population.filter((column,) => column.pk > 0).sort((a, b,) => a.pk - b.pk)
      .map((column,) => column.name);

    expect(pkColumns,).toEqual(["location_id", "species_id",],);

    const entryFks = raw.query("PRAGMA foreign_key_list('bestiary_entries')",).all() as {
      table: string;
      from: string;
      to: string;
    }[];

    expect(entryFks,).toHaveLength(1,);
    expect(entryFks[0],).toMatchObject({ table: "worlds", from: "world_id", to: "id", },);

    const populationFks = raw.query("PRAGMA foreign_key_list('location_population')",).all() as {
      table: string;
      from: string;
      to: string;
    }[];

    expect(populationFks,).toHaveLength(1,);
    expect(populationFks[0],).toMatchObject(
      { table: "bestiary_entries", from: "species_id", to: "id", },
    );
  });

  test("insert/select/delete roundtrip with many-to-one cascades", async () => {
    const migrations = await getMigrationFiles();
    for (const migration of Object.values(migrations,)) {
      await migration.up(kysely,);
    }

    await expect(assertMigrationsNotStale(kysely, migrations,),).resolves.toBeUndefined();

    const userId = "u-" + crypto.randomUUID();
    const worldId = "w-" + crypto.randomUUID();
    await sql`INSERT INTO users (id, username, display_name, created_at) VALUES (${userId}, ${userId}, ${userId}, datetime('now'))`
      .execute(kysely,);

    await sql`INSERT INTO worlds (id, owner_id, name, created_at) VALUES (${worldId}, ${userId}, ${worldId}, datetime('now'))`
      .execute(kysely,);

    const wolfId = "species-" + crypto.randomUUID();
    const mossId = "species-" + crypto.randomUUID();
    for (
      const [id, category, name,] of [
        [wolfId, "monster", "Dire Wolf",],
        [mossId, "flora", "Cave Moss",],
      ] as const
    ) {
      await sql`INSERT INTO bestiary_entries (id, world_id, category, name, behaviour_json, xp_reward, created_at, updated_at)
        VALUES (${id}, ${worldId}, ${category}, ${name}, ${VALID_BEHAVIOUR}, 120, datetime('now'), datetime('now'))`
        .execute(kysely,);
    }

    for (
      const [locationId, speciesId, count,] of [
        ["loc-1", wolfId, 4,],
        ["loc-2", wolfId, 2,],
        ["loc-1", mossId, 40,],
      ] as const
    ) {
      await sql`INSERT INTO location_population (location_id, species_id, count, last_spawn_tick, generation, ecology_pressure)
        VALUES (${locationId}, ${speciesId}, ${count}, 900, 2, 0.5)`
        .execute(kysely,);
    }

    // Select back one population row whole.
    const row = await sql<
      {
        location_id: string;
        species_id: string;
        count: number;
        generation: number;
        ecology_pressure: number;
      }
    >`SELECT location_id, species_id, count, generation, ecology_pressure FROM location_population WHERE location_id = 'loc-1' AND species_id = ${wolfId}`
      .execute(kysely,);

    expect(row.rows,).toEqual([
      { location_id: "loc-1", species_id: wolfId, count: 4, generation: 2, ecology_pressure: 0.5, },
    ],);

    // Composite PK rejects a duplicate (location, species) pair.
    expect(() =>
      sql`INSERT INTO location_population (location_id, species_id) VALUES ('loc-1', ${wolfId})`.execute(
        kysely,
      )
    ).toThrow(/PRIMARY|UNIQUE/i,);

    // The category CHECK rejects vocabulary outside flora|fauna|monster.
    expect(() =>
      sql`INSERT INTO bestiary_entries (id, world_id, category, name) VALUES ('bad-cat', ${worldId}, 'npc', 'Nope')`
        .execute(kysely,)
    ).toThrow(/CHECK constraint failed/,);

    // Many-to-one: one species backs population rows in several locations,
    // so deleting the entry cascades to every row that stocked it.
    await sql`DELETE FROM bestiary_entries WHERE id = ${wolfId}`.execute(kysely,);
    const afterSpeciesDelete = await sql<
      { c: number }
    >`SELECT COUNT(*) AS c FROM location_population WHERE species_id = ${wolfId}`
      .execute(kysely,);

    expect(Number(afterSpeciesDelete.rows[0]?.c ?? 0,),).toBe(0,);
    const mossRows = await sql<{ c: number }>`SELECT COUNT(*) AS c FROM location_population`.execute(kysely,);
    expect(Number(mossRows.rows[0]?.c ?? 0,),).toBe(1,);

    // World delete cascades to the whole catalog.
    await sql`DELETE FROM worlds WHERE id = ${worldId}`.execute(kysely,);
    const entriesLeft = await sql<{ c: number }>`SELECT COUNT(*) AS c FROM bestiary_entries`.execute(kysely,);
    expect(Number(entriesLeft.rows[0]?.c ?? 0,),).toBe(0,);

    // down() fully reverses up(): both tables and their index vanish, and
    // re-applying 074 recreates them empty.
    await down(kysely,);
    const tables = raw
      .query(
        "SELECT name FROM sqlite_master WHERE type IN ('table','index') AND name LIKE '%bestiary%'",
      )
      .all() as { name: string }[];

    expect(tables,).toEqual([],);

    await up(kysely,);
    const recreated = raw.query("SELECT COUNT(*) AS c FROM bestiary_entries",).get() as { c: number };
    expect(recreated.c,).toBe(0,);
  });
});
