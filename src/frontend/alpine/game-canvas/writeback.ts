// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Canvas click writeback — resolves a hit token to a server-owned write.
 * Kept separate so the Alpine component stays inside its size budget.
 */
import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import { jsonBody, } from "../json";
import { toast, } from "../story-state/derived";
import type { GameCanvasEntity, } from "./draw";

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

/**
 * Resolve a clicked token to an owned write: VN choice first, then the map
 * zone at that token's tile and its anchored location. Every write target
 * comes from a server response; the client never invents ids or actors.
 * @param entity hit-tested token
 * @param chatId active chat id, or null before the store resolves
 * @param isDestroyed aborts late responses after an htmx swap
 */
export async function writeCanvasSelection(
  entity: GameCanvasEntity,
  chatId: string | null,
  isDestroyed: () => boolean,
): Promise<void> {
  try {
    if (!chatId) {
      toast("No active chat for canvas selection", "error",);
      return;
    }

    const choicesRes = await apiFetch(`/api/v1/chats/${encodeURIComponent(chatId,)}/vn-choices`, {
      headers: { Accept: "application/json", },
    },);

    if (isDestroyed()) { return; }
    if (choicesRes.ok) {
      const body = await safeResponseJson(choicesRes,) as { choices?: ChoiceWire[] } | null;
      const choice = body?.choices?.find((c,) =>
        c.id === entity.id || (c.label ?? c.text) === (entity.label ?? entity.name)
      );

      if (choice) {
        const res = await apiFetch(
          `/api/v1/chats/${encodeURIComponent(chatId,)}/vn-choices/${encodeURIComponent(choice.id,)}/select`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", },
            body: jsonBody({ choiceId: choice.id, },),
          },
        );

        if (!res.ok) { toast("Choice selection was rejected", "error",); }
        return;
      }
    }

    const alpine = globalThis.Alpine as unknown as {
      store?: (name: string,) => { currentChat?: Record<string, unknown> } | undefined;
    } | undefined;

    const chat = alpine?.store?.("chat",)?.currentChat;
    const worldId = typeof chat?.world_id === "string" ? chat.world_id : null;
    const fromId = typeof chat?.current_location_id === "string" ? chat.current_location_id : null;
    if (!worldId || !fromId) {
      toast("No world location to travel from", "error",);
      return;
    }

    const mapsRes = await apiFetch(`/api/v1/worlds/${encodeURIComponent(worldId,)}/maps`, {
      headers: { Accept: "application/json", },
    },);

    if (isDestroyed()) { return; }
    if (!mapsRes.ok) {
      toast("Map lookup failed", "error",);
      return;
    }

    const mapsBody = await safeResponseJson(mapsRes,) as { data?: MapWire[] } | null;

    // ponytail: grid cells are passed as map tiles; S5 owns the grid→world
    // transform, so no coordinate math changes belong in this lane.
    for (const map of mapsBody?.data ?? []) {
      const zoneRes = await apiFetch(
        `/api/v1/worlds/${encodeURIComponent(worldId,)}/maps/${encodeURIComponent(map.id,)}/zone-at` +
          `?x=${entity.x}&y=${entity.y}&z=0`,
        { headers: { Accept: "application/json", }, },
      );

      if (!zoneRes.ok) { continue; }
      const zoneBody = await safeResponseJson(zoneRes,) as { data?: ZoneWire | null } | null;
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

      if (!travelRes.ok) { toast("Travel was rejected", "error",); }
      return;
    }

    toast("No destination at this tile", "error",);
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error,), "error",);
  }
}

/**
 * Per-component gate: one writeback in flight, so polls and redraws never
 * re-post a click.
 * @param isDestroyed aborts after an htmx swap
 * @returns a void-returning launcher for the given token
 */
export function createCanvasWriteback(
  isDestroyed: () => boolean,
): (entity: GameCanvasEntity, chatId: string | null,) => void {
  let pending = false;
  return (entity, chatId,) => {
    if (pending || isDestroyed()) { return; }
    pending = true;
    void writeCanvasSelection(entity, chatId, isDestroyed,)
      .finally(() => {
        pending = false;
      },);
  };
}
