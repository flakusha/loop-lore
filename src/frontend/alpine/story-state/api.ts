// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Story-state API fetchers.
 *
 * Best-effort fetchers for the story-mode read model (chat detail, turns,
 * quests, location state, NPCs, participants). Failures log a warning and
 * return a safe default so the component can keep its read-only surfaces
 * populated. Extracted so `story-state.ts` stays under the 250L file-size
 * guard.
 */

import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import { jsonBody, } from "../json";
import { log as rootLog, } from "../logger";
import type { ParticipantRow, } from "./derived";
import type { StoryChatDetail, StoryQuest, StoryTurnRow, } from "./types";

const log = rootLog.child({ module: "story-state-api", },);

/**
 * Fetch the chat detail row for a story chat.
 * @param chatId
 * @returns {Promise<StoryChatDetail | null>}
 */
export async function fetchChatDetail(chatId: string,): Promise<StoryChatDetail | null> {
  try {
    const res = await apiFetch(`/api/v1/chats/${chatId}`, { headers: { Accept: "application/json", }, },);
    if (!res.ok) { return null; }
    const parsedJson: unknown = await safeResponseJson(res,);
    if (parsedJson === null) { throw new Error("Malformed JSON response",); }
    return parsedJson as StoryChatDetail;
  } catch (error) {
    log.warn("Chat detail load failed", { chatId, error, },);
    return null;
  }
}

/**
 * Fetch the world's display name (best-effort).
 * @param worldId
 * @returns {Promise<string | null>}
 */
export async function fetchWorldName(worldId: string,): Promise<string | null> {
  try {
    const res = await apiFetch(`/api/v1/worlds/${worldId}`,);
    if (!res.ok) { return null; }
    const world = await safeResponseJson(res,) as { name?: string };
    if (world === null) { throw new Error("Malformed JSON response",); }
    return world.name ?? null;
  } catch (error) {
    log.warn("World name load failed", { worldId, error, },);
    return null;
  }
}

/**
 * Fetch the latest story turns for a chat.
 * @param chatId
 * @returns {Promise<StoryTurnRow[]>}
 */
export async function fetchStoryTurns(chatId: string,): Promise<StoryTurnRow[]> {
  try {
    const res = await apiFetch(`/api/v1/chats/${chatId}/story-turns?pageSize=50`,);
    if (!res.ok) { return []; }
    const data = await safeResponseJson(res,) as { data?: StoryTurnRow[] };
    if (data === null) { throw new Error("Malformed JSON response",); }
    return data.data ?? [];
  } catch (error) {
    log.warn("Story turns load failed", { chatId, error, },);
    return [];
  }
}

/** Rows per request when walking the world quest log. */
const QUEST_PAGE_SIZE = 100;

/**
 * Fetch every world quest row, page by page.
 *
 * The quest log is a history view (status pills for completed/failed, "No
 * quests." empty state), and `handleListQuests` defaults to every
 * non-abandoned row ordered by `priority desc`. A single `?pageSize=100`
 * request therefore truncated silently: past 100 quests the active ones could
 * fall off the ordered page and simply be absent, with no error and no empty
 * state. Walking the pages is correct at any quest count.
 * @param worldId
 * @returns {Promise<StoryQuest[]>}
 */
export async function fetchQuests(worldId: string,): Promise<StoryQuest[]> {
  const quests: StoryQuest[] = [];
  try {
    for (let page = 1;; page++) {
      const res = await apiFetch(
        `/api/v1/worlds/${worldId}/quests?pageSize=${QUEST_PAGE_SIZE}&page=${page}`,
      );

      // A mid-walk failure keeps what was already collected rather than
      // throwing away a partial log; the next refresh retries from page 1.
      if (!res.ok) { return quests; }
      const body = await safeResponseJson(res,) as { data?: StoryQuest[]; pagination?: { total?: number } };
      if (body === null) { throw new Error("Malformed JSON response",); }
      const rows = body.data ?? [];
      quests.push(...rows,);
      // Two independent stop conditions: a short page means the last page, and
      // `total` bounds the walk so a server that ignores `page` cannot spin.
      if (rows.length < QUEST_PAGE_SIZE) { return quests; }
      if ((body.pagination?.total ?? 0) <= quests.length) { return quests; }
    }
  } catch (error) {
    log.warn("Quests load failed", { worldId, error, },);
    return quests;
  }
}

/** Location story-state (time/weather/atmosphere/description), best-effort. */
export interface LocationState {
  timeOfDay: string | null;
  weather: string | null;
  atmosphere: string | null;
  description: string | null;
}

/**
 * Fetch a location's story state, tolerating response shape drift.
 * @param locationId
 * @returns {Promise<LocationState | null>}
 */
export async function fetchLocationState(locationId: string,): Promise<LocationState | null> {
  try {
    const res = await apiFetch(`/api/v1/locations/${locationId}/state`,);
    if (!res.ok) { return null; }
    return normalizeLocationState(await safeResponseJson(res,) as Record<string, unknown> | null,);
  } catch (error) {
    log.warn("Location state load failed", { locationId, error, },);
    return null;
  }
}

/** Editable location-state fields sent to PUT /api/v1/locations/:id/state. */
export interface LocationStatePatch {
  time_of_day?: string;
  weather?: string;
  atmosphere?: string;
  description_override?: string;
}

/**
 * Normalize a location-state row (or `{ state }` wrapper), tolerating drift.
 * @param row
 * @returns {LocationState | null}
 * @throws {Error} when the response body was not a JSON object (null)
 */
export function normalizeLocationState(
  row: Record<string, unknown> | null,
): LocationState | null {
  if (row === null) { throw new Error("Malformed JSON response",); }
  const state = (row.state as Record<string, unknown>) ?? row;
  return {
    timeOfDay: typeof state.time_of_day === "string" ? state.time_of_day : null,
    weather: typeof state.weather === "string" ? state.weather : null,
    atmosphere: typeof state.atmosphere === "string" ? state.atmosphere : null,
    description: typeof state.description_override === "string" ? state.description_override : null,
  };
}

/**
 * Update a location story state via PUT; returns the written state.
 * @param locationId
 * @param patch at least one field (backend schema requires minProperties: 1)
 * @returns {Promise<LocationState | null>} written state, null on failure
 */
export async function putLocationState(
  locationId: string,
  patch: LocationStatePatch,
): Promise<LocationState | null> {
  try {
    const res = await apiFetch(`/api/v1/locations/${locationId}/state`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", },
      body: jsonBody(patch,),
    },);

    if (!res.ok) { return null; }
    return normalizeLocationState(await safeResponseJson(res,) as Record<string, unknown> | null,);
  } catch (error) {
    log.warn("Location state update failed", { locationId, error, },);
    return null;
  }
}

/**
 * Fetch NPCs present at a location within a world.
 * @param worldId
 * @param locationId
 * @returns {Promise<{ actorId: string; displayName: string; }[] | null>}
 */
export async function fetchNpcsAt(
  worldId: string,
  locationId: string,
): Promise<{ actorId: string; displayName: string }[] | null> {
  try {
    const res = await apiFetch(`/api/v1/worlds/${worldId}/npcs-at/${locationId}`,);
    if (!res.ok) { return null; }
    const parsedJson2: unknown = await safeResponseJson(res,);
    if (parsedJson2 === null) { throw new Error("Malformed JSON response",); }
    return parsedJson2 as { actorId: string; displayName: string }[];
  } catch (error) {
    log.warn("NPC-at-location load failed", { worldId, locationId, error, },);
    return null;
  }
}

/**
 * Fetch chat participants for turn-order display.
 * @param chatId
 * @returns {Promise<ParticipantRow[] | null>}
 */
export async function fetchParticipants(chatId: string,): Promise<ParticipantRow[] | null> {
  try {
    const res = await apiFetch(`/api/v1/chats/${chatId}/participants`,);
    if (!res.ok) { return null; }
    const parsedJson3: unknown = await safeResponseJson(res,);
    if (parsedJson3 === null) { throw new Error("Malformed JSON response",); }
    return parsedJson3 as ParticipantRow[];
  } catch (error) {
    log.warn("Participants load failed", { chatId, error, },);
    return null;
  }
}
