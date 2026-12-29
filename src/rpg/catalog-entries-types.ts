// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import type { BestiaryBehaviour, BestiaryCategory, } from "./bestiary-catalog";

/** One `bestiary_entries` row as returned by the catalog service. */
export interface BestiaryCatalogEntry {
  id: string;
  world_id: string;
  category: BestiaryCategory;
  name: string;
  description: string | null;
  behaviour_json: string | null;
  stats_json: string | null;
  loot_table_id: string | null;
  xp_reward: number | null;
  quest_ids_json: string | null;
  habitat_json: string | null;
  generation_json: string | null;
  created_at: string;
  updated_at: string;
}

/** One `location_population` row. */
export interface LocationPopulationRow {
  location_id: string;
  species_id: string;
  count: number;
  last_death_tick: number | null;
  last_spawn_tick: number | null;
  generation: number;
  ecology_pressure: number;
}

/** Authorable fields of a catalog entry. */
export interface CatalogEntryInput {
  category: BestiaryCategory;
  name: string;
  description?: string | null;
  behaviour?: BestiaryBehaviour;
  stats?: Record<string, number>;
  lootTableId?: string | null;
  xpReward?: number | null;
  questIds?: string[];
  habitat?: Record<string, unknown>;
  generation?: Record<string, unknown>;
}

export interface CreateCatalogEntryOptions {
  db: Kysely<DB>;
  worldId: string;
  entry: CatalogEntryInput;
  now: Date;
}

export interface ListCatalogEntriesOptions {
  db: Kysely<DB>;
  worldId: string;
}

export interface GetCatalogEntryOptions {
  db: Kysely<DB>;
  worldId: string;
  entryId: string;
}

/** Editable fields of a catalog entry. `worldId` is immutable. */
export interface CatalogEntryPatch {
  category?: BestiaryCategory;
  name?: string;
  description?: string | null;
  behaviour?: BestiaryBehaviour;
  stats?: Record<string, number>;
  lootTableId?: string | null;
  xpReward?: number | null;
  questIds?: string[];
  habitat?: Record<string, unknown>;
  generation?: Record<string, unknown>;
}

export interface UpdateCatalogEntryOptions {
  db: Kysely<DB>;
  worldId: string;
  entryId: string;
  patch: CatalogEntryPatch;
  now: Date;
}

export interface DeleteCatalogEntryOptions {
  db: Kysely<DB>;
  worldId: string;
  entryId: string;
}

export interface LocationPopulationOptions {
  db: Kysely<DB>;
  worldId: string;
  locationId: string;
}
