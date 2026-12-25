// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Items Service — Definition Dispatchers
 *
 * CRUD over item definitions (templates): create, get, and list.
 */
import { StackableState, } from "../../db/enums";
import type { ItemCategory, } from "../../db/enums";
import { safeJsonStringify, uid, } from "../../utils";
import { parseItemEffects, } from "./effects";
import { DuplicateItemDefinitionError, } from "./types";
import type { ItemDefinition, ItemState, } from "./types";

/**
 * Create a new item definition. Rejects a duplicate `(worldId, name, category)`
 * tuple with `DuplicateItemDefinitionError`, carrying the existing id.
 * @param state
 * @param def
 * @param hardId - Optional deterministic row id (config template seeding)
 * @returns {Promise<string>}
 * @throws {DuplicateItemDefinitionError} when the tuple already exists
 */
export async function createDefinition(
  state: ItemState,
  def: ItemDefinition,
  hardId?: string,
): Promise<string> {
  parseItemEffects(def.properties.effects,);
  const existing = await state.db
    .selectFrom("items",)
    .select("id",)
    .where("world_id", "=", def.worldId,)
    .where("name", "=", def.name,)
    .where("category", "=", def.category,)
    .orderBy("created_at", "asc",)
    .executeTakeFirst();

  if (existing) {
    throw new DuplicateItemDefinitionError(existing.id,);
  }

  const id = hardId ?? uid();
  await state.db
    .insertInto("items",)
    .values({
      id,
      world_id: def.worldId,
      name: def.name,
      description: def.description,
      category: def.category,
      rarity: def.rarity,
      stackable: def.stackable ? StackableState.Stackable : StackableState.Unique,
      max_stack: def.maxStack,
      properties: (() => {
        const r = safeJsonStringify(def.properties,);
        return r.ok ? r.value : "{}";
      })(),
      value: def.value,
      weight: def.weight,
      // Pending (approved: false) definitions are not live: consumption
      // surfaces filter on approved_at IS NULL until a world owner approves.
      approved_at: def.approved === false ? null : new Date().toISOString(),
    },)
    .execute();

  return id;
}

/**
 * List PENDING (approved_at IS NULL) definitions in a world, oldest first —
 * the world owner's review queue.
 * @param state
 * @param worldId
 * @returns pending item rows
 */
export async function listPendingDefinitions(state: ItemState, worldId: string,) {
  return state.db
    .selectFrom("items",)
    .selectAll()
    .where("world_id", "=", worldId,)
    .where("approved_at", "is", null,)
    .orderBy("created_at", "asc",)
    .execute();
}

/**
 * Approve a pending definition (sets approved_at). Approving an already-live
 * row is a no-op that still returns the id.
 * @param state
 * @param worldId
 * @param itemId
 * @returns the row id, or null when the id is unknown or outside the world
 */
export async function approveDefinition(state: ItemState, worldId: string, itemId: string,): Promise<string | null> {
  const row = await state.db
    .selectFrom("items",)
    .select("id",)
    .where("id", "=", itemId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!row) { return null; }

  await state.db
    .updateTable("items",)
    .set({ approved_at: new Date().toISOString(), },)
    .where("id", "=", itemId,)
    .execute();

  return row.id;
}

/** Get item definition by ID */
/**
 * Get item definition by ID. Requires worldId to prevent cross-world IDOR.
 * @param state
 * @param itemId
 * @param worldId
 * @returns the item row, or null if not found or mismatched worldId
 */
export async function getDefinition(state: ItemState, itemId: string, worldId: string,) {
  return (await state.db.selectFrom("items",).selectAll().where("id", "=", itemId,).where("world_id", "=", worldId,)
    .executeTakeFirst()) ?? null;
}

/**
 * List item definitions in a world
 * @param state
 * @param worldId
 * @param category
 * @returns all item rows in the world, optionally filtered by category
 */
export async function listDefinitions(state: ItemState, worldId: string, category?: ItemCategory,) {
  let query = state.db.selectFrom("items",).selectAll().where("world_id", "=", worldId,);

  if (category) {
    query = query.where("category", "=", category,);
  }

  return query.execute();
}
