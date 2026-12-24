// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { jsonStringifyOr, } from "../../utils.js";
import { log, } from "./log.js";
import type { RpgServiceDeps, } from "./types.js";

/** */
export interface CreateLootTableParams {
  name: string;
  sourceType: string;
  sourceId?: string;
}

/**
 * @param deps
 * @param params
 * @returns {Promise<string>}
 */
export async function createLootTable(
  deps: RpgServiceDeps,
  params: CreateLootTableParams,
): Promise<string> {
  const { database, } = deps;
  const id = crypto.randomUUID();

  await database
    .insertInto("loot_tables",)
    .values({
      id,
      name: params.name,
      source_type: params.sourceType,
      source_id: params.sourceId ?? null,
      total_weight: 0,
    },)
    .execute();

  log().debug("Created loot table", { id, name: params.name, },);
  return id;
}

/** */
export interface AddLootEntryParams {
  lootTableId: string;
  itemName: string;
  description?: string;
  itemType: string;
  rarity: string;
  weight: number;
  minQuantity?: number;
  maxQuantity?: number;
  minLevel?: number;
  metadata?: Record<string, unknown>;
}

/**
 * @param deps
 * @param params
 * @returns {Promise<string>}
 * @throws {Error} when weight is negative, a quantity bound is not a
 *   non-negative integer, or minQuantity exceeds maxQuantity
 */
export async function addLootEntry(
  deps: RpgServiceDeps,
  params: AddLootEntryParams,
): Promise<string> {
  const minQuantity = params.minQuantity ?? 1;
  const maxQuantity = params.maxQuantity ?? 1;
  if (params.weight < 0) {
    throw new Error(`addLootEntry: weight must be >= 0, got ${params.weight}`,);
  }

  if (!Number.isInteger(minQuantity,) || minQuantity < 0) {
    throw new Error(
      `addLootEntry: minQuantity must be a non-negative integer, got ${minQuantity}`,
    );
  }

  if (!Number.isInteger(maxQuantity,) || maxQuantity < 0) {
    throw new Error(
      `addLootEntry: maxQuantity must be a non-negative integer, got ${maxQuantity}`,
    );
  }

  if (minQuantity > maxQuantity) {
    throw new Error(
      `addLootEntry: minQuantity (${minQuantity}) must be <= maxQuantity (${maxQuantity})`,
    );
  }

  const { database, } = deps;
  const id = crypto.randomUUID();

  await database
    .insertInto("loot_entries",)
    .values({
      id,
      loot_table_id: params.lootTableId,
      item_name: params.itemName,
      description: params.description ?? null,
      item_type: params.itemType,
      rarity: params.rarity,
      weight: params.weight,
      min_quantity: minQuantity,
      max_quantity: maxQuantity,
      min_level: params.minLevel ?? 0,
      metadata: jsonStringifyOr(params.metadata ?? {},),
    },)
    .execute();

  // Update total weight
  await database
    .updateTable("loot_tables",)
    .set((eb,) => ({
      total_weight: eb("total_weight", "+", params.weight,),
      updated_at: new Date().toISOString(),
    }))
    .where("id", "=", params.lootTableId,)
    .execute();

  log().debug("Added loot entry", { id, itemName: params.itemName, },);
  return id;
}

/**
 * Clamp a stored quantity range to an ordered, non-negative integer window.
 * Legacy rows may be inverted (max < min) or fractional; the roll must never
 * produce a quantity below the configured minimum.
 * @param minQuantity - configured minimum quantity
 * @param maxQuantity - configured maximum quantity
 * @returns the ordered integer bounds to roll within
 */
function clampQuantityRange(
  minQuantity: number,
  maxQuantity: number,
): { min: number; max: number } {
  const min = Math.max(0, Math.ceil(minQuantity,),);
  const max = Math.max(min, Math.floor(maxQuantity,),);
  return { min, max, };
}

/**
 * Effective level gate for a stored entry (`min_level`). Legacy rows may
 * store negative or fractional values; such rows gate nothing (treated as 0).
 * @param entry - raw stored row shape
 * @returns the gate level, never below 0
 */
function effectiveMinLevel(entry: { min_level: number },): number {
  return Number.isInteger(entry.min_level,) && entry.min_level > 0
    ? entry.min_level
    : 0;
}

/**
 * @param deps
 * @param lootTableId
 * @param characterLevel - level of the character rolling the table. Entries
 *   whose stored `min_level` exceeds it are excluded from the roll and the
 *   weighted pick renormalises over the remaining entries (total probability
 *   stays 1). When omitted, no level gate applies.
 * @returns the rolled entry, or null when the table is empty, unknown, or
 *   every entry is gated above the character's level
 */
export async function rollLootTable(
  deps: RpgServiceDeps,
  lootTableId: string,
  characterLevel?: number,
): Promise<
  {
    itemName: string;
    description: string | null;
    itemType: string;
    rarity: string;
    quantity: number;
  } | null
> {
  const { database, } = deps;

  // Get all entries
  const stored = await database
    .selectFrom("loot_entries",)
    .where("loot_table_id", "=", lootTableId,)
    .selectAll()
    .execute();

  const entries = stored.filter(
    (entry,) => characterLevel === undefined || effectiveMinLevel(entry,) <= characterLevel,
  );

  if (entries.length === 0) {
    return null;
  }

  // `used` is an AUDIT marker only ("this table has been rolled at least
  // once") — it deliberately does not gate re-rolls; loot tables are
  // repeatable by design (see dice-xp-loot.coverage.test.ts).
  await database
    .updateTable("loot_tables",)
    .set({ used: 1, },)
    .where("id", "=", lootTableId,)
    .execute();

  // Weighted random selection: weights sum over the level-gated entries, so
  // the pick is uniform over them without a separate renormalisation step.
  let totalWeight = 0;
  for (const e of entries) { totalWeight += e.weight; }
  let random = Math.random() * totalWeight;

  for (const entry of entries) {
    random -= entry.weight;
    if (random <= 0) {
      // Legacy inverted rows (max < min) would roll below the configured
      // minimum; clamp the range so min <= max. New inverted rows are
      // rejected by addLootEntry.
      const { min, max, } = clampQuantityRange(
        entry.min_quantity,
        entry.max_quantity,
      );

      const quantity = min + Math.floor(Math.random() * (max - min + 1),);

      return {
        itemName: entry.item_name,
        description: entry.description,
        itemType: entry.item_type,
        rarity: entry.rarity,
        quantity,
      };
    }
  }

  // Fallback (should not happen)
  const fallback = entries[0]!;
  return {
    itemName: fallback.item_name,
    description: fallback.description,
    itemType: fallback.item_type,
    rarity: fallback.rarity,
    quantity: clampQuantityRange(
      fallback.min_quantity,
      fallback.max_quantity,
    ).min,
  };
}
