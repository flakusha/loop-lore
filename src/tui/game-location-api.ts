// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI HTTP layer for game-state (scene grid) and location explorer/travel
 * routes. Clones the rpg-world-api Result/setFetch seam; every path is
 * /api/v1-scoped.
 */
import { type FetchFailure, safeFetch as _realFetch, } from "../utils";
import { API_BASE, } from "./chat";

/** Result shape shared by every call. */
export type GameLocationResult<T,> = { ok: true; data: T } | { ok: false; error: string; status?: number };

/** A loosely-typed server row; renderers pick the fields they show. */
export type GameLocationRow = Record<string, unknown>;

/** One token on the scene grid. */
export interface GameSceneEntity {
  id: string;
  name: string;
  kind: string;
  x: number;
  y: number;
  color?: string;
  label?: string;
}

/** One item marker on the scene grid. */
export interface GameSceneItem {
  id: string;
  name: string;
  x: number;
  y: number;
}

/** Spatial snapshot of the scene (fenced game-state payload). */
export interface GameScene {
  grid: { width: number; height: number };
  entities: GameSceneEntity[];
  items?: GameSceneItem[];
  caption?: string;
}

/** Movement/add/remove diff of two consecutive scenes. */
export interface GameSceneAnalysis {
  movements: { entityId: string; from: { x: number; y: number }; to: { x: number; y: number } }[];
  added: string[];
  removed: string[];
  caption?: string;
}

/** GET /chats/:id/game-state payload (latest snapshot + diff). */
export interface LatestGameStateView {
  messageId: string | null;
  createdAt: string;
  state: GameScene;
  analysis: GameSceneAnalysis | null;
}

/** GET /worlds/:worldId/location-explorer payload (capped at 500 each). */
export interface LocationExplorerView {
  locations: GameLocationRow[];
  states: GameLocationRow[];
}

/** POST .../travel reply. */
export interface TravelOutcomeView {
  edgeId: string;
  actorId: string;
  toId: string;
  mode: string;
  goldCharged: number | null;
}

let _fetch = _realFetch;

/** @param fn - replacement for the real `safeFetch` (test seam) */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** Server reasons are untrusted text: strip markup, bound length (rpg-world-api clone). */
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
function failure<T,>(status: number | undefined, reason?: string,): GameLocationResult<T> {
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
): Promise<GameLocationResult<T>> {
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
function rows(data: unknown, key: string,): GameLocationRow[] {
  if (Array.isArray(data,)) { return data as GameLocationRow[]; }
  if (data !== null && typeof data === "object" && key in data) {
    const value: unknown = Reflect.get(data, key,);
    if (Array.isArray(value,)) { return value as GameLocationRow[]; }
  }

  return [];
}

/** List call whose payload nests rows under `key` (or is a bare array). */
async function listRows(
  path: string,
  sessionToken: string | undefined,
  key: string,
): Promise<GameLocationResult<GameLocationRow[]>> {
  const result = await call<unknown>(path, sessionToken,);
  return result.ok ? { ok: true, data: rows(result.data, key,), } : result;
}

// ── Chat resolution (current location for the slash verbs) ────────────────────

/** @param options - chat id + token */
export function resolveChatLocationId(
  options: { chatId: string; sessionToken?: string },
): Promise<GameLocationResult<string | null>> {
  return call<{ current_location_id?: string | null; location_id?: string | null }>(
    `/chats/${encodeURIComponent(options.chatId,)}`,
    options.sessionToken,
  ).then((r,) =>
    r.ok
      ? { ok: true, data: r.data.current_location_id ?? r.data.location_id ?? null, }
      : r
  );
}

// ── Game state / scene ────────────────────────────────────────────────────────

/** @param options - chat id + token */
export function loadGameState(
  options: { chatId: string; sessionToken?: string },
): Promise<GameLocationResult<LatestGameStateView>> {
  return call<LatestGameStateView>(
    `/chats/${encodeURIComponent(options.chatId,)}/game-state`,
    options.sessionToken,
  );
}

/** @param options - chat id, optional limit + token */
export function loadGameStateHistory(
  options: { chatId: string; limit?: number; sessionToken?: string },
): Promise<GameLocationResult<GameLocationRow[]>> {
  const path = `/chats/${encodeURIComponent(options.chatId,)}/game-states?limit=${
    encodeURIComponent(String(options.limit ?? 20,),)
  }`;

  return listRows(path, options.sessionToken, "data",);
}

// ── Location explorer / path / edges / travel ─────────────────────────────────

/** @param options - world id + token */
export function loadLocationExplorer(
  options: { worldId: string; sessionToken?: string },
): Promise<GameLocationResult<LocationExplorerView>> {
  return call<LocationExplorerView>(
    `/worlds/${encodeURIComponent(options.worldId,)}/location-explorer`,
    options.sessionToken,
  ).then((r,) =>
    r.ok
      ? {
        ok: true,
        data: {
          locations: rows(r.data, "locations",),
          states: rows(r.data, "states",),
        },
      }
      : r
  );
}

/** @param options - world + location ids + token */
export function loadLocationDetails(
  options: { worldId: string; locId: string; sessionToken?: string },
): Promise<GameLocationResult<GameLocationRow>> {
  return call<GameLocationRow>(
    `/worlds/${encodeURIComponent(options.worldId,)}/locations/${encodeURIComponent(options.locId,)}/details`,
    options.sessionToken,
  );
}

/** @param options - world + location ids + token */
export function loadLocationPath(
  options: { worldId: string; locId: string; sessionToken?: string },
): Promise<GameLocationResult<GameLocationRow[]>> {
  return listRows(
    `/worlds/${encodeURIComponent(options.worldId,)}/locations/${encodeURIComponent(options.locId,)}/path`,
    options.sessionToken,
    "data",
  );
}

/** @param options - world + location ids + token */
export function listLocationEdges(
  options: { worldId: string; locId: string; sessionToken?: string },
): Promise<GameLocationResult<GameLocationRow[]>> {
  return listRows(
    `/worlds/${encodeURIComponent(options.worldId,)}/locations/${encodeURIComponent(options.locId,)}/edges`,
    options.sessionToken,
    "data",
  );
}

/** @param options - world + from/to location ids, travel mode + token */
export function travelToLocation(
  options: { worldId: string; locId: string; toId: string; mode: string; sessionToken?: string },
): Promise<GameLocationResult<TravelOutcomeView>> {
  return call<TravelOutcomeView>(
    `/worlds/${encodeURIComponent(options.worldId,)}/locations/${encodeURIComponent(options.locId,)}/travel`,
    options.sessionToken,
    { method: "POST", body: { toId: options.toId, mode: options.mode, }, },
  );
}
