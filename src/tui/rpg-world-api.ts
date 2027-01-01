// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 256
// Single TUI RPG-world HTTP client surface; world/party endpoints share one Result/fetch seam.

/**
 * TUI RPG-world HTTP layer — crafting (recipes/stations/craft), trade
 * (balance/history/offers), GM notes (shadow/white + reveal). Clones the
 * `content-api.ts` seam: `setFetch` test swap, `{ ok }` Result envelope,
 * `/api/v1` prefix (backend defaults `/api`, mounted `/api/v1`).
 * Orders, trade execute/counter are deliberately excluded (item-line picking).
 */
import { type FetchFailure, safeFetch as _realFetch, } from "../utils";
import { API_BASE, } from "./chat";

/** Result shape shared by every call. */
export type RpgWorldResult<T,> = { ok: true; data: T } | { ok: false; error: string; status?: number };

/** A loosely-typed server row; renderers pick the fields they show. */
export type RpgWorldRow = Record<string, unknown>;

let _fetch = _realFetch;

/** @param fn - replacement for the real `safeFetch` (test seam) */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** Server reasons are untrusted text: strip markup, bound length (content-api clone). */
function sanitizeReason(text: string,): string | undefined {
  const value = text.replace(/<[^>]*>/g, "",).replace(/\s+/g, " ",).trim();
  if (!value) { return undefined; }
  return value.length > 200 ? `${value.slice(0, 200,)}…` : value;
}

/** @param error - failed fetch, whose body is present only when opted in */
function serverReason(error: Error,): string | undefined {
  const body = (error as FetchFailure).body;
  if (typeof body === "string") { return body; }
  if (body !== null && typeof body === "object" && "error" in body && typeof body.error === "string") {
    return body.error;
  }

  if (body !== null && typeof body === "object" && "message" in body && typeof body.message === "string") {
    return body.message;
  }

  return undefined;
}

/** @param status - HTTP status, when the server answered */
function failure<T,>(status: number | undefined, reason?: string,): RpgWorldResult<T> {
  if (status === 401) { return { ok: false, error: "Session expired — sign in again", status, }; }
  return {
    ok: false,
    error: sanitizeReason(reason ?? "",) ?? (status !== undefined ? `HTTP ${status}` : "request failed"),
    status,
  };
}

interface CallOptions {
  method?: string;
  body?: unknown;
}

/** One authenticated call under /api/v1; unwraps a `{ data }` envelope when present. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  options: CallOptions = {},
): Promise<RpgWorldResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}/api/v1${path}`, {
      method: options.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: options.body,
      includeErrorBody: true,
      handle401: false,
    },);

    if (!result.ok) { return failure(result.status, serverReason(result.error,),); }
    const payload: unknown = result.data;
    const data = payload !== null && typeof payload === "object" && "data" in payload ? payload.data : payload;
    return { ok: true, data: data as T, };
  } catch {
    return { ok: false, error: "request failed", };
  }
}

/** @param data - payload after envelope unwrap */
function rows(data: unknown, key: string,): RpgWorldRow[] {
  if (Array.isArray(data,)) { return data as RpgWorldRow[]; }
  if (data !== null && typeof data === "object" && key in data) {
    const value: unknown = Reflect.get(data, key,);
    if (Array.isArray(value,)) { return value as RpgWorldRow[]; }
  }

  return [];
}

/** List call whose payload nests rows under `key` (or is a bare array). */
async function listRows(
  path: string,
  sessionToken: string | undefined,
  key: string,
): Promise<RpgWorldResult<RpgWorldRow[]>> {
  const result = await call<unknown>(path, sessionToken,);
  return result.ok ? { ok: true, data: rows(result.data, key,), } : result;
}

/** @param value - raw query value */
function qs(value: string | number | undefined, name: string,): string {
  return value !== undefined && value !== "" ? `&${name}=${encodeURIComponent(String(value,),)}` : "";
}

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
