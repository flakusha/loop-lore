// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Real API fetchers for the World Edit NPC management tabs.
 *
 * Every request goes through `apiFetch` (which throws on non-2xx and attaches
 * `.status`); an injected fetcher keeps unit tests deterministic and parallel-safe.
 * @module frontend/alpine/npc-api
 */
import { safeResponseJson, } from "./json";

/** Request seam; production uses `apiFetch` via a lazy import. */
export type NpcFetcher = (url: string, init?: RequestInit,) => Promise<Response>;

/** Production request seam — avoids loading browser-only htmx in unit tests. */
async function defaultNpcFetcher(url: string, init?: RequestInit,): Promise<Response> {
  const { apiFetch, } = await import("./htmx");
  return apiFetch(url, init,);
}

/** HTTP status of a failed NPC API request (undefined on transport/JSON error). */
export class NpcApiError extends Error {
  constructor(readonly status: number | undefined, message: string,) {
    super(message,);
    this.name = "NpcApiError";
  }
}

/** Existing localized keys for HTTP error states (no new locale keys). */
export function npcErrorKey(status: number | undefined,): string {
  if (status === 401) { return "errors.unauthorized"; }
  if (status === 403) { return "errors.forbidden"; }
  if (status === 404) { return "errors.notFound"; }
  return "errors.loadFailed";
}

/** Status attached by `feFetch` to its thrown `FetchFailure`. */
export function npcErrorStatus(error: unknown,): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

/** Actor row as served by GET /api/v1/actors. */
export interface NpcActorRow {
  id: string;
  display_name: string;
  actor_type: string;
  description: string | null;
  avatar_asset_id: string | null;
}

/** Faction row as served by GET /api/v1/worlds/:worldId/factions. */
export interface NpcFactionRow {
  id: string;
  world_id: string;
  name: string;
  description: string;
  alignment: string;
}

/** NPC state row as served by GET /api/v1/worlds/:worldId/npc-states. */
export interface NpcStateRow {
  id: string;
  actor_id: string;
  world_id: string;
  location_id: string | null;
  health: number;
  mental_state: string;
  knowledge: string;
  relationships: string;
  inventory: string;
  schedule: string;
  created_at: string;
  updated_at: string;
}

/** Faction member row as served by GET .../factions/:factionId/members. */
export interface NpcFactionMemberRow {
  id: string;
  actorId: string;
  name: string | null;
  role: string;
  joinedAt: string;
}

/** Karma profile as served by GET /api/v1/worlds/:worldId/actors/:actorId/karma. */
export interface NpcKarmaProfile {
  overall: number;
  categories: Record<string, number>;
  tier: string;
}

/** Standing row as served by GET .../factions/:factionId/standing. */
export interface NpcStandingRow {
  standing: number;
  tier: string;
}

const CAST_PAGE_SIZE = 200;

async function getJson<T,>(url: string, fetcher: NpcFetcher,): Promise<T> {
  let res: Response;
  try {
    res = await fetcher(url,);
  } catch (e) {
    throw new NpcApiError(
      npcErrorStatus(e,),
      e instanceof Error ? e.message : "Request failed",
    );
  }

  const body = await safeResponseJson(res,) as T | null;
  if (body === null) { throw new NpcApiError(res.status, "Malformed JSON response",); }
  return body;
}

/** Fetch the real actor cast for the NPC viewer. */
export async function fetchNpcActors(
  fetcher: NpcFetcher = defaultNpcFetcher,
): Promise<NpcActorRow[]> {
  const body = await getJson<{ data?: NpcActorRow[] }>(
    `/api/v1/actors?pageSize=${CAST_PAGE_SIZE}`,
    fetcher,
  );

  return Array.isArray(body.data,) ? body.data : [];
}

/** Fetch factions defined in one world (scoped by `requireWorldAccess`). */
export async function fetchWorldFactions(
  worldId: string,
  fetcher: NpcFetcher = defaultNpcFetcher,
): Promise<NpcFactionRow[]> {
  const body = await getJson<{ data?: NpcFactionRow[] }>(
    `/api/v1/worlds/${encodeURIComponent(worldId,)}/factions`,
    fetcher,
  );

  return Array.isArray(body.data,) ? body.data : [];
}

/** Fetch every NPC state row in one world (location, health, inventory, schedule). */
export async function fetchNpcStates(
  worldId: string,
  fetcher: NpcFetcher = defaultNpcFetcher,
): Promise<NpcStateRow[]> {
  const body = await getJson<{ data?: NpcStateRow[] }>(
    `/api/v1/worlds/${encodeURIComponent(worldId,)}/npc-states`,
    fetcher,
  );

  return Array.isArray(body.data,) ? body.data : [];
}

/** Fetch seated members of one faction (actor id, display name, role). */
export async function fetchFactionMembers(
  worldId: string,
  factionId: string,
  fetcher: NpcFetcher = defaultNpcFetcher,
): Promise<NpcFactionMemberRow[]> {
  const body = await getJson<{ data?: NpcFactionMemberRow[] }>(
    `/api/v1/worlds/${encodeURIComponent(worldId,)}/factions/${encodeURIComponent(factionId,)}/members`,
    fetcher,
  );

  return Array.isArray(body.data,) ? body.data : [];
}

/** Fetch one actor's karma in one world (overall score, categories, tier). */
export async function fetchActorKarma(
  worldId: string,
  actorId: string,
  fetcher: NpcFetcher = defaultNpcFetcher,
): Promise<NpcKarmaProfile> {
  const body = await getJson<{ data?: NpcKarmaProfile }>(
    `/api/v1/worlds/${encodeURIComponent(worldId,)}/actors/${encodeURIComponent(actorId,)}/karma`,
    fetcher,
  );

  if (!body.data) { throw new NpcApiError(undefined, "Malformed JSON response",); }
  return body.data;
}

/**
 * Fetch one actor's standing with one faction, guarded by
 * `requireFactionsInWorld` so cross-world faction ids fail with 404.
 */
export async function fetchFactionStanding(
  worldId: string,
  actorId: string,
  factionId: string,
  fetcher: NpcFetcher = defaultNpcFetcher,
): Promise<NpcStandingRow> {
  const body = await getJson<{ data?: NpcStandingRow }>(
    `/api/v1/worlds/${encodeURIComponent(worldId,)}/actors/${encodeURIComponent(actorId,)}/factions/${
      encodeURIComponent(factionId,)
    }/standing`,
    fetcher,
  );

  if (!body.data) { throw new NpcApiError(undefined, "Malformed JSON response",); }
  return body.data;
}
