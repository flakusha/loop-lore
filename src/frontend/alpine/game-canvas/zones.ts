// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Zone layer for the in-chat canvas — map + zone reads through the existing
 * world routes (the same chat-authorized surface the click writeback uses).
 * A failed read resolves to null so the caller keeps its last good layer
 * instead of blanking the canvas.
 */
import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";

/** Zone rectangle in map-tile (world) coordinates. */
export interface CanvasZone {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Fractal location this zone stands for; null until anchored. */
  locationId: string | null;
}

/** Active chat world binding, read from the Alpine chat store. */
export interface ChatWorld {
  worldId: string | null;
  locationId: string | null;
}

/**
 * Read the active chat world/location from the Alpine `chat` store.
 * @returns world and current location ids, or nulls when unbound
 */
export function readChatWorld(): ChatWorld {
  const alpine = globalThis.Alpine as unknown as {
    store?: (name: string,) => { currentChat?: Record<string, unknown> } | undefined;
  } | undefined;

  const chat = alpine?.store?.("chat",)?.currentChat;
  return {
    worldId: typeof chat?.world_id === "string" ? chat.world_id : null,
    locationId: typeof chat?.current_location_id === "string" ? chat.current_location_id : null,
  };
}

/**
 * Fetch every zone of one map through `GET /worlds/:worldId/maps/:mapId/zones`.
 * @param worldId - world owning the map
 * @param mapId - map whose zones are listed
 * @param isDestroyed - aborts late responses after an htmx swap
 * @returns the zones, or null when the read failed (caller keeps last good)
 */
export async function fetchMapZones(
  worldId: string,
  mapId: string,
  isDestroyed: () => boolean,
): Promise<CanvasZone[] | null> {
  try {
    const res = await apiFetch(
      `/api/v1/worlds/${encodeURIComponent(worldId,)}/maps/${encodeURIComponent(mapId,)}/zones`,
      { headers: { Accept: "application/json", }, },
    );

    if (isDestroyed() || !res.ok) { return null; }
    const body = await safeResponseJson(res,) as { data?: CanvasZone[] } | null;
    if (!body || !Array.isArray(body.data,)) { return null; }
    return body.data;
  } catch {
    return null;
  }
}

/**
 * Resolve the zone layer for a freshly polled state.
 * @param state - state payload (only `mapId` is read)
 * @param isDestroyed - aborts late responses after an htmx swap
 * @returns the zones to draw, `[]` when the state has no map binding, or
 *   null when the layer could not be read (caller keeps the last good layer)
 */
export async function loadZoneLayer(
  state: { mapId?: unknown },
  isDestroyed: () => boolean,
): Promise<CanvasZone[] | null> {
  const mapId = typeof state.mapId === "string" ? state.mapId : null;
  if (!mapId) { return []; }
  const { worldId, } = readChatWorld();
  if (!worldId) { return null; }
  return fetchMapZones(worldId, mapId, isDestroyed,);
}
