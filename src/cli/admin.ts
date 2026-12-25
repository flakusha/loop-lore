// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Headless admin read surface behind `lolo admin`. Uses the same bearer-token
 * and API-base resolution as the other `src/cli` modules; no TUI boot, no
 * config writes, and no secret echo.
 */

import { readSessionToken, } from "../auth/session-token";
import { safeJsonParse, } from "../utils";
import { resolveApiBase, } from "../utils/api-base";
import type { HeadlessResult, } from "./headless";

const DEFAULT_API_BASE = process.env.LOOP_LORE_API_BASE_URL ?? "http://localhost:3000";

/** Optional API base and explicit token (stored session token otherwise). */
export interface AdminOptions {
  apiBase?: string;
  token?: string;
}

/** Query values for the paginated user list. */
export interface AdminUsersOptions extends AdminOptions {
  page?: string;
  pageSize?: string;
  q?: string;
  role?: string;
  status?: string;
}

type FetchFn = typeof fetch;
let _fetch: FetchFn = fetch;

/**
 * Swap the HTTP client (tests only).
 * @param fn - replacement for global fetch.
 */
export function setAdminFetch(fn: FetchFn,): void {
  _fetch = fn;
}

/**
 * One authenticated GET. Error text comes from the server body; the token is
 * only ever sent in the Authorization header.
 * @param path - path under the API base, including its query string.
 * @param options - explicit token/API base, or stored token/env base.
 * @returns the parsed body, or an error carrying the server's message/status.
 */
async function get<T,>(path: string, options: AdminOptions,): Promise<HeadlessResult<T>> {
  const token = options.token ?? readSessionToken();
  const headers: Record<string, string> = { Accept: "application/json", };
  if (token) { headers.Authorization = `Bearer ${token}`; }

  let response: Response;
  try {
    response = await _fetch(`${resolveApiBase(DEFAULT_API_BASE, options.apiBase,)}${path}`, {
      headers,
      signal: AbortSignal.timeout(30_000,),
    },);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  const text = await response.text().catch(() => "");
  if (!response.ok) {
    const parsed = safeJsonParse<{ error?: string }>(text,);
    return {
      ok: false,
      error: parsed.ok && parsed.value.error ? parsed.value.error : `HTTP ${response.status}`,
      status: response.status,
    };
  }

  const parsed = safeJsonParse<T>(text,);
  return parsed.ok
    ? { ok: true, data: parsed.value, }
    : { ok: false, error: "Response body is not valid JSON", status: response.status, };
}

/**
 * @param options - token/base resolution.
 * @returns the public health probe body (status, uptime, providers).
 */
export function adminHealth(options: AdminOptions = {},): Promise<HeadlessResult<unknown>> {
  return get("/api/health", options,);
}

/**
 * @param options - token/base resolution.
 * @returns the admin overview counts and daily deltas.
 */
export function adminStats(options: AdminOptions = {},): Promise<HeadlessResult<unknown>> {
  return get("/api/v1/admin/stats", options,);
}

/**
 * @param options - token/base resolution and an optional event tail length.
 * @returns the watchdog state-machine event tail.
 */
export function adminWatchdog(
  options: AdminOptions & { limit?: string } = {},
): Promise<HeadlessResult<unknown>> {
  const limit = options.limit ?? "5";
  return get(`/api/v1/admin/watchdog/events?limit=${encodeURIComponent(limit,)}`, options,);
}

/**
 * @param options - token/base resolution plus optional list filters.
 * @returns the paginated user list (no password hashes or secrets).
 */
export function adminUsers(options: AdminUsersOptions = {},): Promise<HeadlessResult<unknown>> {
  const params = new URLSearchParams();
  for (const key of ["page", "pageSize", "q", "role", "status",] as const) {
    const value = options[key];
    if (value !== undefined) { params.set(key, value,); }
  }

  const query = params.toString();
  return get(`/api/v1/admin/users${query ? `?${query}` : ""}`, options,);
}
