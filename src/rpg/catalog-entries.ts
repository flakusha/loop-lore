// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bestiary catalog CRUD over the 074 tables: world-scoped species entries
 * (`bestiary_entries`) and the read-only per-location population view
 * (`location_population`). Validation of `category` and the behaviour shape
 * is delegated to ./bestiary-catalog so the route layer and this service
 * share one contract; invalid input is rejected before any row is written.
 */
import type { UpdateObject, } from "kysely";
import type { DB, } from "../db/schema";
import { jsonStringifyOr, uid, } from "../utils";
import { LocationWorldMismatchError, } from "./bestiary";
import {
  type BestiaryCategory,
  validateBestiaryBehaviour,
  validateBestiaryCategory,
  validateRepopulationRule,
} from "./bestiary-catalog";
import type {
  BestiaryCatalogEntry,
  CatalogEntryInput,
  CatalogEntryPatch,
  CreateCatalogEntryOptions,
  DeleteCatalogEntryOptions,
  GetCatalogEntryOptions,
  ListCatalogEntriesOptions,
  LocationPopulationOptions,
  LocationPopulationRow,
  UpdateCatalogEntryOptions,
} from "./catalog-entries-types";
import { getRpgLog, } from "./shared/rpg-service-utils";

export type * from "./catalog-entries-types";

/** Thrown when a catalog entry carries an invalid category or behaviour shape. */
export class InvalidCatalogEntryError extends Error {
  /**
   * @param field
   * @param reason
   */
  constructor(field: string, reason: string,) {
    super(`catalog entry: invalid ${field} — ${reason}`,);
    this.name = "InvalidCatalogEntryError";
  }
}

/**
 * Validate the authored parts of an entry; returns the narrowed category.
 * @param entry
 * @throws {InvalidCatalogEntryError} On a bad category or behaviour shape.
 */
function assertValidEntry(entry: CatalogEntryInput | CatalogEntryPatch,): BestiaryCategory {
  if (entry.category !== undefined && !validateBestiaryCategory(entry.category,)) {
    throw new InvalidCatalogEntryError(
      "category",
      `expected one of flora | fauna | monster, got ${String(entry.category,)}`,
    );
  }

  if (entry.behaviour !== undefined && !validateBestiaryBehaviour(entry.behaviour,)) {
    throw new InvalidCatalogEntryError(
      "behaviour",
      "expected aggressiveness/intellect/friendliness in [0, 1], non-empty diet and schedule, boolean territorial, integer pack >= 1",
    );
  }

  if (entry.generation !== undefined) {
    const repopulation = entry.generation.repopulation;
    if (repopulation !== undefined && !validateRepopulationRule(repopulation,)) {
      throw new InvalidCatalogEntryError(
        "repopulation",
        "expected mode one of circadian | seasonal | harvest-regrowth | manual | ecology, positive integer interval, non-negative integer cap, probabilityPerTick in [0, 1] — all four fields required",
      );
    }
  }

  return entry.category as BestiaryCategory;
}

/**
 * Create a world-scoped catalog entry.
 * @param options
 * @returns the stored row, including its generated id.
 * @throws {InvalidCatalogEntryError} When category, behaviour or the
 *   `generation.repopulation` rule is invalid — no row is written.
 */
export async function createCatalogEntry(
  options: CreateCatalogEntryOptions,
): Promise<BestiaryCatalogEntry> {
  const { db, worldId, entry, now, } = options;
  const category = assertValidEntry(entry,);
  if (entry.name.trim() === "") {
    throw new InvalidCatalogEntryError("name", "must not be blank",);
  }

  const at = now.toISOString();
  const row: BestiaryCatalogEntry = {
    id: uid(),
    world_id: worldId,
    category,
    name: entry.name,
    description: entry.description ?? null,
    behaviour_json: entry.behaviour !== undefined ? jsonStringifyOr(entry.behaviour,) : null,
    stats_json: entry.stats !== undefined ? jsonStringifyOr(entry.stats,) : null,
    loot_table_id: entry.lootTableId ?? null,
    xp_reward: entry.xpReward ?? null,
    quest_ids_json: entry.questIds !== undefined ? jsonStringifyOr(entry.questIds,) : null,
    habitat_json: entry.habitat !== undefined ? jsonStringifyOr(entry.habitat,) : null,
    generation_json: entry.generation !== undefined ? jsonStringifyOr(entry.generation,) : null,
    created_at: at,
    updated_at: at,
  };

  await db.insertInto("bestiary_entries",).values(row,).execute();
  getRpgLog("bestiary-catalog",).debug("Created catalog entry", { entryId: row.id, worldId, },);
  return row;
}

/**
 * List a world's catalog entries, newest first.
 * @param options
 * @returns rows scoped to `worldId` only.
 */
export async function listCatalogEntries(
  options: ListCatalogEntriesOptions,
): Promise<BestiaryCatalogEntry[]> {
  const { db, worldId, } = options;
  return await db
    .selectFrom("bestiary_entries",)
    .selectAll()
    .where("world_id", "=", worldId,)
    .orderBy("created_at", "desc",)
    .orderBy("id", "asc",)
    .execute() as BestiaryCatalogEntry[];
}

/**
 * Fetch one entry, scoped to its world.
 * @param options
 * @returns the row, or null when the id does not exist in `worldId`.
 */
export async function getCatalogEntry(
  options: GetCatalogEntryOptions,
): Promise<BestiaryCatalogEntry | null> {
  const { db, worldId, entryId, } = options;
  return ((await db
    .selectFrom("bestiary_entries",)
    .selectAll()
    .where("id", "=", entryId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst()) as BestiaryCatalogEntry | undefined) ?? null;
}

/**
 * Update a world-owned entry in place; only supplied patch fields change.
 * @param options
 * @returns the updated row, or null when the entry does not exist in `worldId`.
 * @throws {InvalidCatalogEntryError} When the patch carries an invalid
 *   category, behaviour or `generation.repopulation` rule — no row is modified.
 */
export async function updateCatalogEntry(
  options: UpdateCatalogEntryOptions,
): Promise<BestiaryCatalogEntry | null> {
  const { db, worldId, entryId, patch, now, } = options;
  assertValidEntry(patch,);
  if (patch.name !== undefined && patch.name.trim() === "") {
    throw new InvalidCatalogEntryError("name", "must not be blank",);
  }

  const existing = await db
    .selectFrom("bestiary_entries",)
    .selectAll()
    .where("id", "=", entryId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!existing) { return null; }

  const values: UpdateObject<DB, "bestiary_entries", "bestiary_entries"> = {
    category: patch.category ?? existing.category,
    name: patch.name ?? existing.name,
    description: patch.description !== undefined ? patch.description : existing.description,
    behaviour_json: patch.behaviour !== undefined ? jsonStringifyOr(patch.behaviour,) : existing.behaviour_json,
    stats_json: patch.stats !== undefined ? jsonStringifyOr(patch.stats,) : existing.stats_json,
    loot_table_id: patch.lootTableId !== undefined ? patch.lootTableId : existing.loot_table_id,
    xp_reward: patch.xpReward !== undefined ? patch.xpReward : existing.xp_reward,
    quest_ids_json: patch.questIds !== undefined ? jsonStringifyOr(patch.questIds,) : existing.quest_ids_json,
    habitat_json: patch.habitat !== undefined ? jsonStringifyOr(patch.habitat,) : existing.habitat_json,
    generation_json: patch.generation !== undefined ? jsonStringifyOr(patch.generation,) : existing.generation_json,
    updated_at: now.toISOString(),
  };

  await db.updateTable("bestiary_entries",).set(values,).where("id", "=", entryId,).execute();
  return await getCatalogEntry({ db, worldId, entryId, },);
}

/**
 * Delete a world-owned entry. `location_population.species_id` cascades on
 * delete via the shipped FK in migration 074, so every population row
 * stocked by this species is removed by the database itself — this function
 * deliberately does not pre-delete them.
 * @param options
 * @returns true when a row was removed.
 */
export async function deleteCatalogEntry(
  options: DeleteCatalogEntryOptions,
): Promise<boolean> {
  const { db, worldId, entryId, } = options;
  const result = await db
    .deleteFrom("bestiary_entries",)
    .where("id", "=", entryId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  return Number(result.numDeletedRows,) > 0;
}

/**
 * The population rows a location currently stocks, with their species.
 * Read-only: counts mutate through the ecology tick, not this service.
 * @param options
 * @returns rows joined with their entry, ordered by species id.
 * @throws {LocationWorldMismatchError} When the location does not belong to
 *   `worldId` (unknown location included).
 */
export async function getLocationPopulation(
  options: LocationPopulationOptions,
): Promise<(LocationPopulationRow & { entry: BestiaryCatalogEntry })[]> {
  const { db, worldId, locationId, } = options;
  const location = await db
    .selectFrom("locations",)
    .select("world_id",)
    .where("id", "=", locationId,)
    .executeTakeFirst();

  if (!location || location.world_id !== worldId) {
    throw new LocationWorldMismatchError(locationId, worldId,);
  }

  const rows = await db
    .selectFrom("location_population",)
    .selectAll()
    .where("location_id", "=", locationId,)
    .orderBy("species_id", "asc",)
    .execute();

  if (rows.length === 0) { return []; }

  const entries = await db
    .selectFrom("bestiary_entries",)
    .selectAll()
    .where("id", "in", rows.map((row,) => row.species_id),)
    .where("world_id", "=", worldId,)
    .execute();

  const byId = new Map(entries.map((entry,) => [entry.id, entry as BestiaryCatalogEntry,]),);
  return rows.flatMap((row,) => {
    const entry = byId.get(row.species_id,);
    return entry === undefined ? [] : [{
      location_id: row.location_id,
      species_id: row.species_id,
      count: row.count,
      last_death_tick: row.last_death_tick,
      last_spawn_tick: row.last_spawn_tick,
      generation: row.generation,
      ecology_pressure: row.ecology_pressure,
      entry,
    },];
  },);
}
