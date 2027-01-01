// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Location item view — the application read-side union of the two item
 * models at one location: loose `world_items` rows placed at the location
 * plus definition-keyed contents of its `location_storage` containers.
 *
 * This mirrors the model-side union the items prompt section already
 * builds (`src/assistant/prompt/sections/items.ts`); both sources stay
 * separate models — nothing is migrated, the bridge exists only on read.
 * Every query is scoped by `worldId`.
 */
import type { Kysely, } from "kysely";
import type { ItemCategory, ItemVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { getAtLocation, } from "./placement";

/** One row of the loose (`world_items`) view — the `getAtLocation` output shape, reused verbatim. */
export interface LooseLocationItem {
  world_item_id: string;
  item_id: string;
  quantity: number;
  visibility: ItemVisibility;
  location_id: string | null;
  owner_actor_id: string | null;
  world_id: string;
  instance_properties: string;
  current_durability: number | null;
  max_durability: number | null;
  is_active: number;
  name: string;
  description: string | null;
  category: ItemCategory;
  rarity: string;
  properties: string;
  value: number;
  weight: number;
}

/** One container-attributed line of the stored (`location_storage_items`) view. */
export interface StoredLocationItem {
  containerId: string;
  containerName: string;
  itemId: string;
  name: string;
  quantity: number;
  description: string | null;
}

/** The full item view of one location: loose rows plus container contents. */
export interface LocationItemView {
  loose: LooseLocationItem[];
  stored: StoredLocationItem[];
}

/**
 * Read a location's full item view: loose `world_items` rows at the
 * location (visible only unless `includeHidden`) and the contents of the
 * location's storage containers, attributed with the container id/name.
 * Rows from other worlds never appear.
 * @param db Kysely handle
 * @param worldId world scope for both sources
 * @param locationId the location to read
 * @param opts optional read knobs (`includeHidden` for the loose view)
 */
export async function getLocationItemView(
  db: Kysely<DB>,
  worldId: string,
  locationId: string,
  opts?: { includeHidden?: boolean },
): Promise<LocationItemView> {
  const loose = await getAtLocation({ db, }, locationId, worldId, opts?.includeHidden ?? false,);

  const stored = await db
    .selectFrom("location_storage_items",)
    .innerJoin("location_storage", "location_storage.id", "location_storage_items.storage_id",)
    .innerJoin("items", "items.id", "location_storage_items.item_id",)
    .select([
      "location_storage.id as containerId",
      "location_storage.name as containerName",
      "location_storage_items.item_id as itemId",
      "location_storage_items.quantity",
      "items.name",
      "items.description",
    ],)
    .where("location_storage.location_id", "=", locationId,)
    .where("location_storage.world_id", "=", worldId,)
    .where("items.world_id", "=", worldId,)
    .orderBy("location_storage.id", "asc",)
    .orderBy("items.name", "asc",)
    .execute();

  return {
    loose,
    stored: stored.map((row,) => ({
      containerId: row.containerId,
      containerName: row.containerName,
      itemId: row.itemId,
      name: row.name,
      quantity: row.quantity,
      description: row.description?.trim() || null,
    })),
  };
}
