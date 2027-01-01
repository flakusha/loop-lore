// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI text surface for game state and location text state:
 *   /game-state                                    — latest grid + history summary
 *   /location-state <locationId>                   — read the location's text state
 *   /location-state <locationId> set key=value ... — update selected string fields
 * Text-only: the canvas stays a browser surface; these commands print a digest.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { API_BASE, type CommandDescriptor, } from "./api";
import {
  formatHistory,
  formatLatest,
  formatLocationState,
  type GameStateHistoryResponse,
  type GameStateLatestResponse,
  LOCATION_STATE_FIELDS,
  type LocationStateField,
  type LocationStateRow,
} from "./game-state-format";
import type { ChatHost, } from "./types";

export {
  type GameStateBinding,
  type GameStateHistoryResponse,
  type GameStateHistoryRow,
  type GameStateLatest,
  type GameStateLatestResponse,
  LOCATION_STATE_FIELDS,
  type LocationStateField,
  type LocationStateRow,
} from "./game-state-format";

/** Client-only commands this module adds to the completion/help strip. */
export const GAME_STATE_COMMANDS: CommandDescriptor[] = [
  { name: "game-state", descriptionKey: "commands.gameState", },
  { name: "location-state", descriptionKey: "commands.locationState", },
];

/** Result of one game-state API call. */
export type GameStateResult<T,> = { ok: true; data: T } | { ok: false; error: string; status?: number };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** One authenticated JSON call returning the raw response body. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; body?: unknown } = {},
): Promise<GameStateResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: init.body,
      handle401: false,
    },);

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message,
        ...(result.status !== undefined ? { status: result.status, } : {}),
      };
    }

    return { ok: true, data: result.data as T, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

const LOCATION_USAGE =
  "Usage: /location-state <locationId> | /location-state <locationId> set weather=<value> time_of_day=<value> atmosphere=<value> description_override=<value>";

/** Print one system line in the transcript. */
function status(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/** `/game-state`: latest state + recent history for the active chat. */
async function dispatchGameState(host: ChatHost, rest: string[],): Promise<boolean> {
  if (!host.chatId) {
    host.showError("No active chat. Create or select a chat first.",);
    return true;
  }

  if (rest.length > 0) {
    host.showError("Usage: /game-state",);
    return true;
  }

  const chatId = encodeURIComponent(host.chatId,);
  const latest = await call<GameStateLatestResponse>(
    `/api/v1/chats/${chatId}/game-state`,
    host.sessionToken,
  );

  if (!latest.ok) {
    if (latest.status === 404) {
      status(host, "No game state for this chat.",);
    } else {
      host.showError(`Game state failed: ${latest.error}`,);
    }

    return true;
  }

  const history = await call<GameStateHistoryResponse>(
    `/api/v1/chats/${chatId}/game-states?limit=5`,
    host.sessionToken,
  );

  if (!history.ok) {
    if (history.status === 404) {
      status(host, "No game-state history for this chat.",);
    } else {
      host.showError(`Game-state history failed: ${history.error}`,);
    }

    return true;
  }

  const lines = [
    `Game state — ${host.chatId}`,
    ...formatLatest(latest.data.data, latest.data.binding ?? null,),
    ...formatHistory(history.data.data ?? [],),
  ];

  status(host, lines.join("\n",),);
  return true;
}

/** Parse `key=value` assignments; returns an error message on invalid input. */
function parseLocationUpdates(
  tokens: string[],
): { ok: true; updates: Partial<Record<LocationStateField, string>> } | { ok: false; error: string } {
  if (tokens.length === 0) {
    return { ok: false, error: LOCATION_USAGE, };
  }

  const updates: Partial<Record<LocationStateField, string>> = {};
  for (const token of tokens) {
    const eq = token.indexOf("=",);
    if (eq <= 0) {
      return { ok: false, error: `Invalid assignment "${token}". ${LOCATION_USAGE}`, };
    }

    const key = token.slice(0, eq,);
    const value = token.slice(eq + 1,);
    if (!(LOCATION_STATE_FIELDS as readonly string[]).includes(key,)) {
      return {
        ok: false,
        error: `Unknown key "${key}". ${LOCATION_USAGE}`,
      };
    }

    if (value.trim() === "") {
      return { ok: false, error: `Empty value for "${key}". ${LOCATION_USAGE}`, };
    }

    updates[key as LocationStateField] = value;
  }

  return { ok: true, updates, };
}

/** `/location-state <locationId> [set key=value ...]`. */
async function dispatchLocationState(host: ChatHost, rest: string[],): Promise<boolean> {
  const [locationId, verb, ...assignments] = rest;
  if (!locationId) {
    host.showError(LOCATION_USAGE,);
    return true;
  }

  if (verb === undefined) {
    const result = await call<LocationStateRow>(
      `/api/v1/locations/${encodeURIComponent(locationId,)}/state`,
      host.sessionToken,
    );

    if (!result.ok) {
      if (result.status === 404) {
        host.showError(`Location state not found: ${locationId}`,);
      } else {
        host.showError(`Location state failed: ${result.error}`,);
      }

      return true;
    }

    if (result.data === null || result.data === undefined) {
      host.showError(`Location state not found: ${locationId}`,);
      return true;
    }

    status(host, formatLocationState(locationId, result.data,),);
    return true;
  }

  if (verb !== "set") {
    host.showError(LOCATION_USAGE,);
    return true;
  }

  const parsed = parseLocationUpdates(assignments,);
  if (!parsed.ok) {
    host.showError(parsed.error,);
    return true;
  }

  const result = await call<LocationStateRow>(
    `/api/v1/locations/${encodeURIComponent(locationId,)}/state`,
    host.sessionToken,
    { method: "PUT", body: parsed.updates, },
  );

  if (!result.ok) {
    if (result.status === 404) {
      host.showError(`Location state not found: ${locationId}`,);
    } else {
      host.showError(`Location state update failed: ${result.error}`,);
    }

    return true;
  }

  if (result.data === null || result.data === undefined) {
    host.showError(`Location state update returned no row: ${locationId}`,);
    return true;
  }

  status(host, `Updated ${locationId}\n${formatLocationState(locationId, result.data,)}`,);
  return true;
}

/**
 * Dispatch game-state/location-state slash commands. Returns false for
 * unowned commands; malformed text for an owned command is rejected with
 * usage and never falls through to the LLM.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 * @returns true when the text was handled
 */
export async function dispatchGameStateCommand(host: ChatHost, text: string,): Promise<boolean> {
  const [cmd, ...rest] = text.split(/\s+/,);
  if (cmd === "/game-state") { return dispatchGameState(host, rest,); }
  if (cmd === "/location-state") { return dispatchLocationState(host, rest,); }
  if (cmd?.startsWith("/game-state",) || cmd?.startsWith("/location-state",)) {
    host.showError(
      cmd.startsWith("/game-state",) ? "Usage: /game-state" : LOCATION_USAGE,
    );

    return true;
  }

  return false;
}
