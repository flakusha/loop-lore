// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 256
// Single TUI RPG-world HTTP client surface; world/party endpoints share one Result/fetch seam.

/**
 * TUI RPG-world HTTP layer — crafting (recipes/stations/craft), trade
 * (balance/history/offers), GM notes (shadow/white + reveal). The transport
 * seam (`setFetch` test swap, `{ ok }` Result envelope, `/api/v1` prefix)
 * lives in `rpg-world-api-call.ts`.
 * Orders, trade execute/counter are deliberately excluded (item-line picking).
 */
import { call, listRows, qs, type RpgWorldResult, type RpgWorldRow, } from "./rpg-world-api-call";

export type { RpgWorldResult, RpgWorldRow, } from "./rpg-world-api-call";
export { setFetch, } from "./rpg-world-api-call";

// ── Chat resolution (world/actor for the slash verbs) ────────────────────────

/** @param options - chat id + token */
export function getChatWorldId(
  options: { chatId: string; sessionToken?: string },
): Promise<RpgWorldResult<string | null>> {
  return call<{ world_id?: string | null }>(`/chats/${encodeURIComponent(options.chatId,)}`, options.sessionToken,)
    .then((r,) => r.ok ? { ok: true, data: r.data.world_id ?? null, } : r);
}

/** @param options - chat id + token */
export function resolveChatActorId(
  options: { chatId: string; sessionToken?: string },
): Promise<RpgWorldResult<string | null>> {
  return listRows(`/chats/${encodeURIComponent(options.chatId,)}/participants`, options.sessionToken, "participants",)
    .then((r,) => {
      if (!r.ok) { return r; }
      const impersonated = r.data.find((p,) => typeof p.impersonate_actor_id === "string" && p.impersonate_actor_id);
      const actorId = impersonated?.impersonate_actor_id;
      const first = r.data[0];
      return {
        ok: true as const,
        data: typeof actorId === "string" ? actorId : (typeof first?.actor_id === "string" ? first.actor_id : null),
      };
    },);
}

// ── Crafting ─────────────────────────────────────────────────────────────────

/** @param options - world id + token */
export function listCraftingRecipes(
  options: { worldId: string; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow[]>> {
  return listRows(`/worlds/${encodeURIComponent(options.worldId,)}/recipes`, options.sessionToken, "recipes",);
}

/** @param options - world + recipe ids + token */
export function getCraftingRecipe(
  options: { worldId: string; recipeId: string; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow>> {
  return call(
    `/worlds/${encodeURIComponent(options.worldId,)}/recipes/${encodeURIComponent(options.recipeId,)}`,
    options.sessionToken,
  );
}

/** @param options - world/actor/recipe ids, optional station instance + token */
export function craftAttempt(options: {
  worldId: string;
  actorId: string;
  recipeId: string;
  stationInstanceId?: string;
  sessionToken?: string;
},): Promise<RpgWorldResult<RpgWorldRow>> {
  return call(`/worlds/${encodeURIComponent(options.worldId,)}/craft`, options.sessionToken, {
    method: "POST",
    body: {
      actorId: options.actorId,
      recipeId: options.recipeId,
      ...(options.stationInstanceId ? { stationInstanceId: options.stationInstanceId, } : {}),
    },
  },);
}

/** @param options - world id + token */
export function listCraftingStations(
  options: { worldId: string; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow[]>> {
  return listRows(
    `/worlds/${encodeURIComponent(options.worldId,)}/crafting-stations`,
    options.sessionToken,
    "stationDefs",
  );
}

/** @param options - world + station def ids + token */
export function listStationInstances(
  options: { worldId: string; stationDefId: string; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow[]>> {
  return listRows(
    `/worlds/${encodeURIComponent(options.worldId,)}/crafting-stations/${
      encodeURIComponent(options.stationDefId,)
    }/instances`,
    options.sessionToken,
    "instances",
  );
}

// ── Trade (no execute, no counter — item-line picking excluded) ─────────────

/** @param options - world/actor ids, optional currency + token */
export function getTradeBalance(
  options: { worldId: string; actorId: string; currency?: string; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow>> {
  return call(
    `/worlds/${encodeURIComponent(options.worldId,)}/trade/balance?actorId=${encodeURIComponent(options.actorId,)}${
      qs(options.currency, "currency",)
    }`,
    options.sessionToken,
  );
}

/** @param options - world/actor ids, optional limit + token */
export function getTradeHistory(
  options: { worldId: string; actorId: string; limit?: number; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow[]>> {
  return listRows(
    `/worlds/${encodeURIComponent(options.worldId,)}/trade/history?actorId=${encodeURIComponent(options.actorId,)}${
      qs(options.limit, "limit",)
    }`,
    options.sessionToken,
    "history",
  );
}

/** @param options - world/actor ids + token */
export function listTradeOffers(
  options: { worldId: string; actorId: string; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow[]>> {
  return listRows(
    `/worlds/${encodeURIComponent(options.worldId,)}/trade/offers?actorId=${encodeURIComponent(options.actorId,)}`,
    options.sessionToken,
    "offers",
  );
}

/** @param options - world/offer/actor ids + token */
export function acceptTradeOffer(
  options: { worldId: string; offerId: string; actorId: string; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow>> {
  return call(
    `/worlds/${encodeURIComponent(options.worldId,)}/trade/offers/${encodeURIComponent(options.offerId,)}/accept`,
    options.sessionToken,
    {
      method: "POST",
      body: { actorId: options.actorId, },
    },
  );
}

/** @param options - world/offer ids + buyer actor id + token */
export function cancelTradeOffer(
  options: { worldId: string; offerId: string; actorId: string; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow>> {
  return call(
    `/worlds/${encodeURIComponent(options.worldId,)}/trade/offers/${encodeURIComponent(options.offerId,)}/cancel`,
    options.sessionToken,
    {
      method: "POST",
      body: { buyerActorId: options.actorId, },
    },
  );
}

// ── GM notes (chat-scoped) ───────────────────────────────────────────────────

/** @param options - chat id + token */
export function listShadowNotes(
  options: { chatId: string; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow[]>> {
  return listRows(`/chats/${encodeURIComponent(options.chatId,)}/shadow-notes`, options.sessionToken, "items",);
}

/** @param options - chat id, note body + token */
export function createShadowNote(
  options: { chatId: string; body: RpgWorldRow; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow>> {
  return call(`/chats/${encodeURIComponent(options.chatId,)}/shadow-notes`, options.sessionToken, {
    method: "POST",
    body: options.body,
  },);
}

/** @param options - chat + note ids + token */
export function deleteShadowNote(
  options: { chatId: string; noteId: string; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow>> {
  return call(
    `/chats/${encodeURIComponent(options.chatId,)}/shadow-notes/${encodeURIComponent(options.noteId,)}`,
    options.sessionToken,
    { method: "DELETE", },
  );
}

/** @param options - chat + note ids, optional revealedTo ids + token */
export function revealShadowNote(
  options: { chatId: string; noteId: string; revealedTo?: string[]; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow>> {
  return call(
    `/chats/${encodeURIComponent(options.chatId,)}/shadow-notes/${encodeURIComponent(options.noteId,)}/reveal`,
    options.sessionToken,
    {
      method: "POST",
      body: options.revealedTo ? { revealedTo: options.revealedTo, } : undefined,
    },
  );
}

/** @param options - chat id + token */
export function listWhiteNotes(
  options: { chatId: string; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow[]>> {
  return listRows(`/chats/${encodeURIComponent(options.chatId,)}/whitenotes`, options.sessionToken, "items",);
}

/** @param options - chat id, note body + token */
export function createWhiteNote(
  options: { chatId: string; body: RpgWorldRow; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow>> {
  return call(`/chats/${encodeURIComponent(options.chatId,)}/whitenotes`, options.sessionToken, {
    method: "POST",
    body: options.body,
  },);
}

/** @param options - chat + note ids + token */
export function deleteWhiteNote(
  options: { chatId: string; noteId: string; sessionToken?: string },
): Promise<RpgWorldResult<RpgWorldRow>> {
  return call(
    `/chats/${encodeURIComponent(options.chatId,)}/whitenotes/${encodeURIComponent(options.noteId,)}`,
    options.sessionToken,
    { method: "DELETE", },
  );
}
