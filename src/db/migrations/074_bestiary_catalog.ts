// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 074_bestiary_catalog — species catalog plus per-location population.
 *
 * `bestiary_entries` is the world-scoped species definition (flora / fauna /
 * monster) carrying behaviour, stats, loot, XP and quest bindings as JSON
 * columns. `location_population` is one row per (location, species) pair
 * tracking the resident count as repopulation and ecology pressure evolve.
 *
 * The relationship is many-to-one: one species row backs population rows in
 * many locations, so deleting an entry cascades to every location that
 * stocked it; deleting a world cascades to its catalog.
 *
 * This is distinct from the substrate `monster_templates` / `monster_spawns`
 * pair from 006_crafting_rpg, which models placed spawn instances.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("bestiary_entries",)
    .addColumn("id", "text", (col,) => col.primaryKey(),)
    .addColumn("world_id", "text", (col,) => col.notNull().references("worlds.id",).onDelete("cascade",),)
    .addColumn(
      "category",
      "text",
      (col,) => col.notNull().check(sql`category IN ('flora', 'fauna', 'monster')`,),
    )
    .addColumn("name", "text", (col,) => col.notNull(),)
    .addColumn("description", "text",)
    .addColumn("behaviour_json", "text",)
    .addColumn("stats_json", "text",)
    .addColumn("loot_table_id", "text",)
    .addColumn("xp_reward", "integer",)
    .addColumn("quest_ids_json", "text",)
    .addColumn("habitat_json", "text",)
    .addColumn("generation_json", "text",)
    .addColumn("created_at", "text", (col,) => col.defaultTo(sql`(datetime('now'))`,).notNull(),)
    .addColumn("updated_at", "text", (col,) => col.defaultTo(sql`(datetime('now'))`,).notNull(),)
    .execute();

  await database.schema
    .createTable("location_population",)
    .addColumn("location_id", "text", (col,) => col.notNull(),)
    .addColumn("species_id", "text", (col,) => col.notNull().references("bestiary_entries.id",).onDelete("cascade",),)
    .addColumn("count", "integer", (col,) => col.notNull().defaultTo(0,),)
    .addColumn("last_death_tick", "integer",)
    .addColumn("last_spawn_tick", "integer",)
    .addColumn("generation", "integer", (col,) => col.notNull().defaultTo(0,),)
    .addColumn("ecology_pressure", "real", (col,) => col.notNull().defaultTo(0,),)
    .addPrimaryKeyConstraint("location_population_pk", ["location_id", "species_id",],)
    .execute();

  await sql`CREATE INDEX "idx_bestiary_entries_world_category" on "bestiary_entries" ("world_id", "category")`
    .execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.dropTable("location_population",).execute();
  await database.schema.dropTable("bestiary_entries",).execute();
}
