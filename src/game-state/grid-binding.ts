// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Server-side grid -> map binding for a chat.
 *
 * The model emits a bare tactical grid; the canvas only draws map zones
 * behind its tokens when the state carries a binding. This resolves that
 * binding from the chat world: the map owning a zone anchored to the chat
 * current location wins, otherwise the world oldest 2D map. Grid cells are
 * map tiles (origin 0,0, cellSize 1), so a token authored at a location
 * world coordinates lands in that location zone.
 * @module game-state/grid-binding
 */
import type { Kysely, Transaction, } from "kysely";
import { MapType, } from "../db/enums-story";
import type { DB, } from "../db/schema";
import { listMaps, } from "../worlds/maps";

/** A chat grid bound to one world map (grid cell == map tile). */
export interface ChatGridBinding {
  mapId: string;
  originX: number;
  originY: number;
  cellSize: number;
}

/**
 * Resolve which map a chat grid is drawn over.
 * @param db - Kysely handle
 * @param args.worldId - world the chat plays in
 * @param args.locationId - the chat current location, or null
 * @returns the binding, or null when the world owns no 2D map
 */
export async function resolveChatGridBinding(
  db: Kysely<DB> | Transaction<DB>,
  { worldId, locationId, }: { worldId: string; locationId: string | null },
): Promise<ChatGridBinding | null> {
  const maps = (await listMaps(db, worldId,)).filter((map,) => map.map_type === MapType.TwoD);
  if (maps.length === 0) { return null; }

  // A zone anchored to the chat location names the map the scene sits in;
  // idx_map_zones_location keeps this one indexed lookup.
  const anchored = locationId === null
    ? undefined
    : await db
      .selectFrom("map_zones",)
      .innerJoin("world_maps", "world_maps.id", "map_zones.map_id",)
      .select("world_maps.id as map_id",)
      .where("world_maps.world_id", "=", worldId,)
      .where("map_zones.location_id", "=", locationId,)
      .executeTakeFirst();

  const map = maps.find((candidate,) => candidate.id === anchored?.map_id) ?? maps[0]!;
  return { mapId: map.id, originX: 0, originY: 0, cellSize: 1, };
}
