// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * CanvasScene read model for the in-chat canvas — one fetch replaces the
 * former game-state -> zones -> maps waterfall. The click writeback still
 * reads the chat world binding through {@link readChatWorld}.
 */
import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import type { GameStateBody, } from "./draw";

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

/** Chat grid -> map binding served by the scene. */
export interface CanvasSceneBinding {
  mapId: string;
  originX: number;
  originY: number;
  cellSize: number;
}

/** Bound world map; `tileUrl` is a signed URL or null when no tile exists. */
export interface CanvasSceneMap {
  id: string;
  name: string;
  width: number;
  height: number;
  tileAssetId: string | null;
  tileUrl: string | null;
}

/** One CanvasScene view-model payload from GET /chats/:id/canvas-scene. */
export interface CanvasScene {
  schemaVersion: number;
  chatId: string;
  binding: CanvasSceneBinding | null;
  map: CanvasSceneMap | null;
  zones: CanvasZone[];
  state: GameStateBody["state"] | null;
  analysis: GameStateBody["analysis"] | null;
  objects: unknown[];
}

/** Outcome of one scene fetch; callers branch without catching. */
export type CanvasSceneResult =
  | { status: "ok"; scene: CanvasScene }
  | { status: "not-found" }
  | { status: "destroyed" }
  | { status: "http-error"; httpStatus: number }
  | { status: "malformed" }
  | { status: "failed"; message: string };

/**
 * Fetch the chat CanvasScene in one request.
 * @param chatId - chat whose scene is read
 * @param isDestroyed - drops a late response after an htmx swap
 * @returns the parsed scene or the failure classification
 */
export async function fetchCanvasScene(
  chatId: string,
  isDestroyed: () => boolean,
): Promise<CanvasSceneResult> {
  try {
    const res = await apiFetch(
      `/api/v1/chats/${encodeURIComponent(chatId,)}/canvas-scene`,
      { headers: { Accept: "application/json", }, allowNon2xx: true, },
    );

    if (isDestroyed()) { return { status: "destroyed", }; }
    if (res.status === 404) { return { status: "not-found", }; }
    if (!res.ok) { return { status: "http-error", httpStatus: res.status, }; }
    const scene = await safeResponseJson(res,) as CanvasScene | null;
    if (isDestroyed()) { return { status: "destroyed", }; }
    if (!scene || typeof scene !== "object" || Array.isArray(scene,)) {
      return { status: "malformed", };
    }

    return { status: "ok", scene, };
  } catch (error) {
    return { status: "failed", message: error instanceof Error ? error.message : String(error,), };
  }
}
