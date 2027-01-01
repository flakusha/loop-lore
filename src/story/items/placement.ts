// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** World-scoped item placement and location lookup. */
import { ItemCategory, ItemRarity, ItemVisibility, StackableState, } from "../../db/enums";
import { safeJsonStringify, uid, } from "../../utils";
import { encodeProperties, } from "./instance-state";
import type { DurabilityOverride, ItemState, } from "./types";
import { ItemWorldMismatchError, UniqueItemAlreadyExistsError, } from "./types";

async function requireDefinition(state: ItemState, itemId: string, worldId: string,) {
  const definition = await state.db
    .selectFrom("items",)
    .selectAll()
    .where("id", "=", itemId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!definition) { throw new ItemWorldMismatchError(itemId, worldId,); }
  return definition;
}

async function requireUniqueSlot(state: ItemState, itemId: string, worldId: string,): Promise<void> {
  const existing = await state.db
    .selectFrom("world_items",)
    .innerJoin("items", "items.id", "world_items.item_id",)
    .select("world_items.id",)
    .where("world_items.world_id", "=", worldId,)
    .where("world_items.item_id", "=", itemId,)
    .where("items.stackable", "=", StackableState.Unique,)
    .where("items.rarity", "in", [ItemRarity.Unique, ItemRarity.Artifact,],)
    .executeTakeFirst();

  if (existing) { throw new UniqueItemAlreadyExistsError(existing.id,); }
}

/**
 * Units of `quantity` that may still be merged into an existing row.
 * `unique` definitions never stack; a `max_stack` that is null/absent or
 * <= 0 means unlimited.
 * @param {number} existingQty
 * @param {number | null | undefined} maxStack
 * @param {StackableState} [stackable]
 * @returns {number}
 */
export function stackHeadroom(
  existingQty: number,
  maxStack: number | null | undefined,
  stackable?: StackableState,
): number {
  if (stackable === StackableState.Unique) { return 0; }
  if (maxStack == null || maxStack <= 0) { return Number.POSITIVE_INFINITY; }
  return Math.max(0, maxStack - Math.max(0, existingQty,),);
}

function durabilityValues(
  definition: { category: ItemCategory; stackable: StackableState },
  override?: DurabilityOverride,
): { current: number | null; max: number | null } {
  if (definition.stackable === StackableState.Stackable || definition.category === ItemCategory.Consumable) {
    return { current: null, max: null, };
  }

  const requestedMax = override?.max ?? Math.max(override?.current ?? 0, 100,);
  const max = Number.isFinite(requestedMax,) ? Math.max(0, requestedMax,) : 100;
  const requestedCurrent = override?.current ?? max;
  const current = Number.isFinite(requestedCurrent,) ? Math.min(Math.max(0, requestedCurrent,), max,) : max;
  return { current, max, };
}

/**
 * 016 invariant: stackable/consumable instances carry NULL durability
 * and stay active; durable instances carry 0 ≤ current ≤ max with
 * `is_active` mirroring `current > 0`.
 * @param {{ category: ItemCategory; stackable: StackableState }} definition
 * @param definition.category
 * @param definition.stackable
 * @param {{ current: number | null; max: number | null }} durabilityState
 * @param durabilityState.current
 * @param durabilityState.max
 * @param {number} isActive
 * @returns {boolean}
 */
export function isItemInstanceStateConsistent(
  definition: { category: ItemCategory; stackable: StackableState },
  durabilityState: { current: number | null; max: number | null },
  isActive: number,
): boolean {
  const durable = definition.stackable !== StackableState.Stackable &&
    definition.category !== ItemCategory.Consumable;

  if (!durable) {
    return durabilityState.current === null && durabilityState.max === null && isActive === 1;
  }

  const { current, max, } = durabilityState;
  if (current === null || max === null) { return false; }
  if (current < 0 || current > max) { return false; }
  return isActive === (current === 0 ? 0 : 1);
}

/**
 * Place item instance in a location
 * @param state
 * @param itemId
 * @param locationId
 * @param worldId
 * @param quantity
 * @param hidden
 * @param respawnable
 * @param spawnCondition
 * @param durability
 * @throws {Error}
 * @throws {Error}
 * @returns {Promise<string>}
 */
export async function placeInLocation(
  state: ItemState,
  itemId: string,
  locationId: string,
  worldId: string,
  quantity = 1,
  hidden = false,
  respawnable = false,
  spawnCondition?: Record<string, unknown>,
  durability?: DurabilityOverride,
): Promise<string> {
  const definition = await requireDefinition(state, itemId, worldId,);
  const location = await state.db
    .selectFrom("locations",)
    .select("id",)
    .where("id", "=", locationId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!location) { throw new ItemWorldMismatchError(locationId, worldId,); }
  await requireUniqueSlot(state, itemId, worldId,);
  const id = uid();
  const durabilityState = durabilityValues(definition, durability,);
  const isActive = durabilityState.current === 0 ? 0 : 1;
  const spawnConditionJson = spawnCondition ? encodeProperties(spawnCondition,) : null;
  if (!isItemInstanceStateConsistent(definition, durabilityState, isActive,)) {
    const detail = safeJsonStringify({
      category: definition.category,
      stackable: definition.stackable,
      ...durabilityState,
      isActive,
    },);

    throw new Error(`world_items instance violates the 016 invariant: ${detail.ok ? detail.value : "{}"}`,);
  }

  // Stack into an existing row that would otherwise be indistinguishable
  // from the row about to be inserted (same item, location and identity
  // columns). Rows that differ — durability drift, per-instance
  // properties, visibility — stay separate; `unique` never merges.
  if (definition.stackable !== StackableState.Unique) {
    const existing = await state.db
      .selectFrom("world_items",)
      .selectAll()
      .where("item_id", "=", itemId,)
      .where("location_id", "=", locationId,)
      .where("world_id", "=", worldId,)
      .where("visibility", "=", hidden ? ItemVisibility.Hidden : ItemVisibility.Visible,)
      .where("respawnable", "=", respawnable ? 1 : 0,)
      .where("spawn_condition", "is", spawnConditionJson,)
      .where("properties", "=", "{}",)
      .where("max_durability", "is", durabilityState.max,)
      .where("current_durability", "is", durabilityState.current,)
      .where("is_active", "=", isActive,)
      .executeTakeFirst();

    if (existing) {
      const headroom = stackHeadroom(existing.quantity, definition.max_stack, definition.stackable,);
      const merged = Math.min(quantity, headroom,);
      if (merged > 0) {
        const res = await state.db
          .updateTable("world_items",)
          .set({ quantity: existing.quantity + merged, },)
          .where("id", "=", existing.id,)
          .where("world_id", "=", worldId,)
          .executeTakeFirst();

        if (Number(res.numUpdatedRows ?? 0,) > 0) {
          const remaining = quantity - merged;
          if (remaining <= 0) { return existing.id; }
          quantity = remaining;
        }
      }
    }
  }

  await state.db
    .insertInto("world_items",)
    .values({
      id,
      world_id: worldId,
      item_id: itemId,
      location_id: locationId,
      quantity,
      visibility: hidden ? ItemVisibility.Hidden : ItemVisibility.Visible,
      respawnable: respawnable ? 1 : 0,
      spawn_condition: spawnConditionJson,
      properties: "{}",
      max_durability: durabilityState.max,
      current_durability: durabilityState.current,
      is_active: isActive,
    },)
    .execute();

  return id;
}

/**
 * Give item instance to an NPC.
 * @param {ItemState} state
 * @param {string} itemId
 * @param {string} actorId
 * @param {string} worldId
 * @param {unknown} quantity
 * @param {DurabilityOverride} durability
 * @throws {Error}
 * @returns {Promise<string>}
 */
export async function giveToNpc(
  state: ItemState,
  itemId: string,
  actorId: string,
  worldId: string,
  quantity = 1,
  durability?: DurabilityOverride,
): Promise<string> {
  const definition = await requireDefinition(state, itemId, worldId,);
  await requireUniqueSlot(state, itemId, worldId,);
  const id = uid();
  const durabilityState = durabilityValues(definition, durability,);
  const isActive = durabilityState.current === 0 ? 0 : 1;
  if (!isItemInstanceStateConsistent(definition, durabilityState, isActive,)) {
    const detail = safeJsonStringify({
      category: definition.category,
      stackable: definition.stackable,
      ...durabilityState,
      isActive,
    },);

    throw new Error(`world_items instance violates the 016 invariant: ${detail.ok ? detail.value : "{}"}`,);
  }

  await state.db
    .insertInto("world_items",)
    .values({
      id,
      world_id: worldId,
      item_id: itemId,
      owner_actor_id: actorId,
      quantity,
      location_id: null,
      visibility: ItemVisibility.Visible,
      respawnable: 0,
      spawn_condition: null,
      properties: "{}",
      max_durability: durabilityState.max,
      current_durability: durabilityState.current,
      is_active: isActive,
    },)
    .execute();

  return id;
}

/**
 * Get items at a location
 * @param state
 * @param locationId
 * @param worldId
 * @param includeHidden
 * @returns {Promise<{ world_id: string; visibility: ItemVisibility; location_id: string | null; item_id: string; owner_actor_id: string | null; quantity: number; max_durability: number | null; ... 10 more ...; instance_properties: string; }[]>}
 */
export async function getAtLocation(state: ItemState, locationId: string, worldId: string, includeHidden = false,) {
  let query = state.db
    .selectFrom("world_items",)
    .innerJoin("items", "items.id", "world_items.item_id",)
    .select([
      "world_items.id as world_item_id",
      "world_items.item_id",
      "world_items.quantity",
      "world_items.visibility",
      "world_items.location_id",
      "world_items.owner_actor_id",
      "world_items.world_id",
      "world_items.properties as instance_properties",
      "world_items.current_durability",
      "world_items.max_durability",
      "world_items.is_active",
      "items.name",
      "items.description",
      "items.category",
      "items.rarity",
      "items.properties",
      "items.value",
      "items.weight",
    ],)
    .where("world_items.location_id", "=", locationId,)
    .where("world_items.world_id", "=", worldId,)
    .where("items.world_id", "=", worldId,);

  if (!includeHidden) {
    query = query.where("world_items.visibility", "=", "visible",);
  }

  return query.execute();
}
