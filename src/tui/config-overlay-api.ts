// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** HTTP seam and value helpers for the TUI config menu overlay. */

import type { ConfigMenuField, ConfigMenuSection, } from "../config/sections/menu";
import { safeFetch as _realFetch, safeJsonParse, safeJsonStringify, } from "../utils";
import type { FetchFailure, } from "../utils/safe-fetch/types";
import { API_BASE, } from "./chat";

/** GET /api/v1/config-menu payload: the server decides what the role sees. */
export interface ConfigMenuPayload {
  role: "admin" | "user";
  sections: ConfigMenuSection[];
}

/** Result of a config-menu call; failures carry the server's message. */
export type ConfigMenuResult<T,> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };

let _fetch = _realFetch;

/** @param fn - replacement for the real `safeFetch` (test seam) */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** @param error - failed fetch, whose body is present only when opted in */
function serverReason(error: Error,): string | undefined {
  const body = (error as FetchFailure).body;
  if (typeof body === "string" && body !== "") { return body; }
  if (body !== null && typeof body === "object" && "error" in body && typeof body.error === "string") {
    return body.error;
  }

  return undefined;
}

async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  method: "GET" | "PATCH",
  body?: unknown,
): Promise<ConfigMenuResult<T>> {
  try {
    const result = await _fetch<T>(`${API_BASE}/api/v1${path}`, {
      method,
      auth: sessionToken ? { sessionToken, } : undefined,
      body,
      includeErrorBody: true,
      handle401: false,
    },);

    if (result.ok) { return { ok: true, data: result.data, }; }
    return {
      ok: false,
      error: serverReason(result.error,) ??
        (result.status !== undefined ? `HTTP ${result.status}` : result.error.message),
      status: result.status,
    };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/**
 * Load the role-filtered config catalog.
 * @param sessionToken - bearer token; omit to run anonymous
 * @returns the catalog, or the server's refusal message
 */
export function loadConfigMenu(sessionToken: string | undefined,): Promise<ConfigMenuResult<ConfigMenuPayload>> {
  return call<ConfigMenuPayload>("/config-menu", sessionToken, "GET",);
}

/**
 * Write one config value through PATCH /api/v1/config-menu.
 * @param key - config key being edited
 * @param value - typed value for that key
 * @param sessionToken - bearer token
 * @returns the acknowledgement, or the server's validation message
 */
export function patchConfigMenuValue(
  key: string,
  value: unknown,
  sessionToken: string | undefined,
): Promise<ConfigMenuResult<{ ok: boolean; key: string }>> {
  return call<{ ok: boolean; key: string }>("/config-menu", sessionToken, "PATCH", { key, value, },);
}

/** @returns the display text for a server-returned field value */
export function formatValue(field: ConfigMenuField, value: unknown,): string {
  if (field.secret) { return "(secret)"; }
  if (value === undefined) { return "(unset)"; }
  if (value === null) { return "null"; }
  if (typeof value === "string") { return value; }
  if (typeof value === "number" || typeof value === "boolean") { return String(value,); }
  const serialized = safeJsonStringify(value,);
  return serialized.ok ? serialized.value : String(value,);
}

/** @returns the editor's initial text for a field */
export function editText(field: ConfigMenuField, value: unknown,): string {
  if (field.secret || value === undefined || value === null) { return ""; }
  return typeof value === "string" ? value : formatValue(field, value,);
}

/** @returns the typed PATCH body value for a raw editor string */
export function coerceValue(field: ConfigMenuField, raw: string,): unknown {
  switch (field.type) {
    case "boolean":
      return raw === "true" || raw === "1";
    case "number": {
      const numeric = Number(raw,);
      return Number.isFinite(numeric,) ? numeric : raw;
    }

    case "array":
    case "object": {
      const parsed = safeJsonParse(raw,);
      return parsed.ok ? parsed.value : raw;
    }

    default:
      return raw;
  }
}
