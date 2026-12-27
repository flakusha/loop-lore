// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Canvas click writeback — resolves a click to a server-owned write.
 * Kept separate so the Alpine component stays inside its size budget.
 */
import { cellToWorld, type GridTransform, } from "../../../game-state/grid-transform";
import { safeResponseJson, } from "../../../utils";
import { getSceneIndex, } from "../../vn/choice-cards-state";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import { toast, } from "../story-state/derived";
import type { GameCanvasEntity, } from "./draw";
import { readChatWorld, } from "./zones";

/** Zone shape from GET .../zone-at (anchored location is server-owned). */
interface ZoneWire {
  id: string;
  locationId: string | null;
}

/** Map shape from GET /worlds/:worldId/maps. */
interface MapWire {
  id: string;
}

/** Choice shape from GET /chats/:id/vn-choices. */
interface ChoiceWire {
  id: string;
  text: string;
  label?: string;
}

/** One click handed to the writeback launcher. */
export interface CanvasWriteClick {
  target: CanvasClickTarget;
  chatId: string | null;
  transform: GridTransform | null;
}

/** What a click resolved to locally before any server write. */
export interface CanvasClickTarget {
  /** Hit token, or null when the click landed on bare ground. */
  entity: GameCanvasEntity | null;
  /** Grid cell X under the pointer (the token cell on a hit). */
  cellX: number;
  /** Grid cell Y under the pointer (the token cell on a hit). */
  cellY: number;
  /** Map the state is bound to, or null to scan every world map. */
  mapId: string | null;
}

/**
 * Select the VN choice a hit token stands for, when the server has one.
 * @param entity - hit token
 * @param chatId - active chat id
 * @param isDestroyed - aborts late responses after an htmx swap
 * @returns true when a choice was matched and the select was posted
 */
async function selectMatchingChoice(
  entity: GameCanvasEntity,
  chatId: string,
  isDestroyed: () => boolean,
): Promise<boolean> {
  // The list route requires the current scene index; the shared VN state owns it.
  const choicesRes = await apiFetch(
    `/api/v1/chats/${encodeURIComponent(chatId,)}/vn-choices?sceneIndex=${getSceneIndex()}`,
    {
      headers: { Accept: "application/json", },
    },
  );

  if (isDestroyed() || !choicesRes.ok) { return false; }
  const body = await safeResponseJson(choicesRes,) as { choices?: ChoiceWire[] } | null;
  const choice = body?.choices?.find((c,) =>
    c.id === entity.id || (c.label ?? c.text) === (entity.label ?? entity.name)
  );

  if (!choice) { return false; }
  const res = await apiFetch(
    `/api/v1/chats/${encodeURIComponent(chatId,)}/vn-choices/${encodeURIComponent(choice.id,)}/select`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: jsonBody({ choiceId: choice.id, },),
    },
  );

  if (!res.ok) { toast(t("toasts.gameCanvas.choiceRejected",), "error",); }
  return true;
}

/**
 * Resolve a click to an owned write: VN choice first (token hits only), then
 * the map zone at the click and its anchored location. Every write target
 * comes from a server response; the client never invents ids or actors, and a
 * zone id never bypasses the travel endpoint authorization.
 * @param target - locally resolved click
 * @param chatId - active chat id, or null before the store resolves
 * @param transform - grid -> world binding, or null for bare-cell maps
 * @param isDestroyed - aborts late responses after an htmx swap
 */
export async function writeCanvasSelection(
  target: CanvasClickTarget,
  chatId: string | null,
  transform: GridTransform | null,
  isDestroyed: () => boolean,
): Promise<void> {
  try {
    if (!chatId) {
      toast(t("toasts.gameCanvas.noChat",), "error",);
      return;
    }

    const { entity, cellX, cellY, mapId, } = target;
    if (entity) {
      if (await selectMatchingChoice(entity, chatId, isDestroyed,)) { return; }
      if (isDestroyed()) { return; }
    } else if (!transform) {
      // Bare ground with no map binding: nothing to resolve, and today
      // behaviour is a no-op (no token, no write).
      return;
    }

    const { worldId, locationId: fromId, } = readChatWorld();
    if (!worldId || !fromId) {
      toast(t("toasts.gameCanvas.noLocation",), "error",);
      return;
    }

    // One shared transform: grid cells become map tiles before the lookup.
    const point = transform ? cellToWorld(transform, cellX, cellY,) : { x: cellX, y: cellY, };
    let mapIds: string[] = mapId ? [mapId,] : [];
    if (!mapId) {
      const mapsRes = await apiFetch(`/api/v1/worlds/${encodeURIComponent(worldId,)}/maps`, {
        headers: { Accept: "application/json", },
      },);

      if (isDestroyed()) { return; }
      if (!mapsRes.ok) {
        toast(t("toasts.gameCanvas.mapLookupFailed",), "error",);
        return;
      }

      const mapsBody = await safeResponseJson(mapsRes,) as { data?: MapWire[] } | null;
      mapIds = (mapsBody?.data ?? []).map((map,) => map.id);
    }

    for (const id of mapIds) {
      const zoneRes = await apiFetch(
        `/api/v1/worlds/${encodeURIComponent(worldId,)}/maps/${encodeURIComponent(id,)}/zone-at` +
          `?x=${point.x}&y=${point.y}&z=0`,
        { headers: { Accept: "application/json", }, },
      );

      if (!zoneRes.ok) { continue; }
      const zoneBody = await safeResponseJson(zoneRes,) as { data?: ZoneWire | null } | null;
      // Server-resolved zone and its anchored location; the client only
      // forwards the location to the authorized travel endpoint.
      const toId = zoneBody?.data?.locationId;
      if (!toId || toId === fromId) { continue; }

      // No actorId: the server picks a caller-owned actor (owner-safe).
      const travelRes = await apiFetch(
        `/api/v1/worlds/${encodeURIComponent(worldId,)}/locations/${encodeURIComponent(fromId,)}/travel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ toId, mode: "walk", },),
        },
      );

      if (!travelRes.ok) { toast(t("toasts.gameCanvas.travelRejected",), "error",); }
      return;
    }

    toast(t("toasts.gameCanvas.noDestination",), "error",);
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error,), "error",);
  }
}

/**
 * Per-component gate: one writeback in flight, so polls and redraws never
 * re-post a click.
 * @param isDestroyed - aborts after an htmx swap
 * @returns a void-returning launcher for the given click
 */
export function createCanvasWriteback(
  isDestroyed: () => boolean,
): (click: CanvasWriteClick,) => void {
  let pending = false;
  return ({ target, chatId, transform, },) => {
    if (pending || isDestroyed()) { return; }
    pending = true;
    void writeCanvasSelection(target, chatId, transform, isDestroyed,)
      .finally(() => {
        pending = false;
      },);
  };
}
