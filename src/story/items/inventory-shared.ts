// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { jsonParseOr, } from "../../utils";
import type { ItemInstance, } from "./types";

/** Common select columns for a world_items row joined to its items definition. */
export const WORLD_ITEM_INSTANCE_SELECT = [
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
] as const;

/** Row shape returned by {@link WORLD_ITEM_INSTANCE_SELECT}. */
export interface WorldItemInstanceRow {
  world_item_id: string;
  item_id: string;
  quantity: number;
  visibility: ItemInstance["visibility"];
  world_id: string;
  properties: string;
  current_durability: number | null;
  max_durability: number | null;
  is_active: number;
  name: string;
  description: string | null;
  category: ItemInstance["category"];
  rarity: ItemInstance["rarity"];
  definition_properties: string;
  value: number;
  weight: number;
}

/** Map a joined world_items+items row to an {@link ItemInstance}. */
export function toItemInstance(row: WorldItemInstanceRow,): ItemInstance {
  return {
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
  };
}
