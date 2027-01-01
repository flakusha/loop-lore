// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Transport seam for the chat-settings TUI layer: the authenticated `call`
 * helper, the swapped-fetch seam and the shared result/row types, split out
 * of `chat-settings-api.ts` so the handler groups stay under the size
 * budget. Handler modules import these; `chat-settings-api.ts` re-exports
 * the public names, so no caller changes.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { API_BASE, } from "./api";

/** Result of any chat-settings call. */
export type ChatSettingsResult<T,> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };

/** Loose row payload for endpoints whose full shape this layer does not render. */
export type SettingsRow = Record<string, unknown>;
let _fetch = _realFetch;

/** Swap the HTTP client (tests only). */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

interface CallOptions {
  method?: string;
  body?: unknown;
}

/** Unwrap a `{ data, meta }` envelope; pass bare payloads (arrays included) through. */
function unwrap(payload: unknown,): unknown {
  if (payload !== null && typeof payload === "object" && !Array.isArray(payload,)) {
    const keys = Object.keys(payload,);
    if (keys.includes("data",) && keys.every((key,) => key === "data" || key === "meta") && "data" in payload) {
      return payload.data;
    }
  }

  return payload;
}

/** One authenticated JSON call against `/api/v1...`. */
export async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  options: CallOptions = {},
): Promise<ChatSettingsResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}${path}`, {
      method: options.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: options.body,
      handle401: false,
    },);

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message,
        status: result.status,
      };
    }

    return { ok: true, data: unwrap(result.data,) as T, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

const enc = encodeURIComponent;

export { enc, };
