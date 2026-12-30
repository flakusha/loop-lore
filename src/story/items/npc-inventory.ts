// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Items Service — NPC Inventory Dispatcher
 *
 * `getNpcInventory` resolves the concrete item instances carried by an
 * NPC (`world_items.owner_actor_id`), joined to their `items` definitions
 * and decoding each row's `properties` JSON. Split out of `instances.ts`
 * to keep that module under the size ceiling.
 */
import { toItemInstance, WORLD_ITEM_INSTANCE_SELECT, } from "./inventory-shared";
import type { ItemInstance, ItemState, } from "./types";

/**
 * Get items carried by an NPC
 * @param state
 * @param actorId
 * @param worldId
 * @returns {Promise<ItemInstance[]>}
 */
export async function getNpcInventory(state: ItemState, actorId: string, worldId: string,): Promise<ItemInstance[]> {
  const rows = await state.db
    .selectFrom("world_items",)
    .innerJoin("items", "items.id", "world_items.item_id",)
    .select(WORLD_ITEM_INSTANCE_SELECT,)
    .where("world_items.owner_actor_id", "=", actorId,)
    .where("world_items.world_id", "=", worldId,)
    .where("items.world_id", "=", worldId,)
    .execute();

  return rows.map(toItemInstance,);
}

/**
 * Get items carried by multiple NPCs in one query (avoids N+1 in
 * world-state context assembly). Returns a map actorId -> inventory.
 * BUG-n-1-queries-in-story-world-state-context-per-participant.
 * @param state
 * @param actorIds
 * @param worldId
 * @returns {Promise<Map<string, ItemInstance[]>>}
 */
export async function getNpcInventoryBatch(
  state: ItemState,
  actorIds: string[],
  worldId: string,
): Promise<Map<string, ItemInstance[]>> {
  if (actorIds.length === 0) {
    return new Map();
  }

  const rows = await state.db
    .selectFrom("world_items",)
    .innerJoin("items", "items.id", "world_items.item_id",)
    .select([
      "world_items.owner_actor_id",
      ...WORLD_ITEM_INSTANCE_SELECT,
    ],)
    .where("world_items.owner_actor_id", "in", actorIds,)
    .where("world_items.world_id", "=", worldId,)
    .where("items.world_id", "=", worldId,)
    .execute();

  const byActor = new Map<string, ItemInstance[]>();
  for (const row of rows) {
    const ownerId = row.owner_actor_id;
    if (ownerId === null) {
      // Unowned row cannot be attributed to any requested actor.
      continue;
    }

    const instance: ItemInstance = toItemInstance(row,);

    const list = byActor.get(ownerId,);
    if (list) {
      list.push(instance,);
    } else {
      byActor.set(ownerId, [instance,],);
    }
  }

  return byActor;
}
