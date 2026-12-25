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
import { jsonParseOr, } from "../../utils";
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
    .select([
      "world_items.id as world_item_id",
      "world_items.item_id",
      "world_items.quantity",
      "world_items.visibility",
      "world_items.world_id",
      "world_items.properties",
      "world_items.current_durability",
      "world_items.max_durability",
      "world_items.is_active",
      "items.name",
      "items.description",
      "items.category",
      "items.rarity",
      "items.properties as definition_properties",
      "items.value",
      "items.weight",
    ],)
    .where("world_items.owner_actor_id", "=", actorId,)
    .orderBy("world_items.created_at", "asc",)
    .orderBy("world_items.id", "asc",)
    .execute();

  return Array.from(rows, (row,) => ({
    worldItemId: row.world_item_id,
    itemId: row.item_id,
    name: row.name,
    description: row.description ?? "",
    category: row.category,
    rarity: row.rarity,
    quantity: row.quantity,
    properties: { ...jsonParseOr(row.definition_properties, {},), ...jsonParseOr(row.properties, {},), },
    worldId: row.world_id,
    isActive: row.is_active === 1,
    currentDurability: row.current_durability,
    maxDurability: row.max_durability,
    value: row.value,
    weight: row.weight,
    visibility: row.visibility,
  }),);
}
