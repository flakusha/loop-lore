// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Items Service — Actor World Inventory
 *
 * `getActorInventory` lists the concrete `world_items` instances an actor owns
 * (`world_items.owner_actor_id` — pickups, loot, quest rewards), joined to
 * their `items` definitions. The flat `actor_items` table never sees these
 * rows; this read-only bridge exposes them to the owner-facing route.
 */
import { toItemInstance, WORLD_ITEM_INSTANCE_SELECT, } from "./inventory-shared";
import type { ItemInstance, ItemState, } from "./types";

/**
 * Get world item instances owned by an actor.
 * @param state
 * @param actorId
 * @returns {Promise<ItemInstance[]>}
 */
export async function getActorInventory(state: ItemState, actorId: string,): Promise<ItemInstance[]> {
  const rows = await state.db
    .selectFrom("world_items",)
    .innerJoin("items", "items.id", "world_items.item_id",)
    .select(WORLD_ITEM_INSTANCE_SELECT,)
    .where("world_items.owner_actor_id", "=", actorId,)
    .orderBy("world_items.created_at", "asc",)
    .orderBy("world_items.id", "asc",)
    .execute();

  return rows.map(toItemInstance,);
}
