// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Headless BYO API key management. The server never returns a stored secret;
 * the list command maps its rows to provider names and timestamps only.
 */

import { readSessionToken, } from "../auth/session-token";
import { safeJsonParse, safeJsonStringify, } from "../utils";
// hint: Logic changed on both sides. Requires understanding intent of each change.
import { resolveApiBase, } from "../utils/api-base";
import type { HeadlessResult, } from "./headless";

/** One stored key as shown to the operator — never the secret itself. */
export interface ByokKeyRow {
  provider: string;
  createdAt: string;
  updatedAt: string;
}

/** Common options: API base and an explicit token (stored token otherwise). */
export interface ByokOptions {
  apiBase?: string;
  token?: string;
}

type FetchFn = typeof fetch;
let _fetch: FetchFn = fetch;

/**
 * Swap the HTTP client (tests only).
 * @param fn - replacement for global fetch.
 */
export function setByokFetch(fn: FetchFn,): void {
  _fetch = fn;
}

interface CallOptions extends ByokOptions {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
}

/**
 * @param path - path under the API base.
 * @param options - method, body, token and base URL.
 * @returns the parsed body, with 204 mapped to `true`.
 */
async function call<T,>(path: string, options: CallOptions,): Promise<HeadlessResult<T>> {
  const token = options.token ?? readSessionToken();
  const headers: Record<string, string> = { Accept: "application/json", };
  if (token) { headers.Authorization = `Bearer ${token}`; }
  let body: string | undefined;
  if (options.body !== undefined) {
    const serialized = safeJsonStringify(options.body,);
    if (!serialized.ok) { return { ok: false, error: serialized.error.message, }; }
    body = serialized.value;
    headers["Content-Type"] = "application/json";
  }

  let response: Response;
  try {
// hint: Logic changed on both sides. Requires understanding intent of each change.
    response = await _fetch(`${resolveApiBase(DEFAULT_API_BASE, options.apiBase,)}${path}`, {
      method: options.method ?? "GET",
      headers,
      body,
      signal: AbortSignal.timeout(30_000,),
    },);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  if (response.status === 204) { return { ok: true, data: true as T, }; }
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
 * @param options - optional API base and explicit token.
 * @returns provider names and timestamps, with no secret values.
 */
export async function listByokKeys(options: ByokOptions = {},): Promise<HeadlessResult<ByokKeyRow[]>> {
  const result = await call<unknown>("/api/v1/user-api-keys", options,);
  if (!result.ok) { return result; }

  const payload = result.data;
  const rows = Array.isArray(payload,) ? payload : (payload as { data?: unknown }).data;
  if (!Array.isArray(rows,)) {
    return { ok: false, error: "Unexpected API key list response", };
  }

  return {
    ok: true,
    data: rows.map((row,) => {
      const item = row as { provider_name?: string; provider?: string; created_at?: string; updated_at?: string };
      return {
        provider: item.provider_name ?? item.provider ?? "",
        createdAt: item.created_at ?? "",
        updatedAt: item.updated_at ?? "",
      };
    },),
  };
}

/**
 * @param options - provider name, secret key, optional display name, token and base.
 * @returns the provider whose key was stored; the key is never echoed back.
 */
export function addByokKey(
  options: ByokOptions & {
    provider: string;
    key: string;
    name?: string;
  },
): Promise<HeadlessResult<{ provider: string }>> {
  return call<{ provider?: string }>("/api/v1/user-api-keys", {
    ...options,
    method: "POST",
    body: { name: options.name ?? options.provider, provider: options.provider, api_key: options.key, },
  },).then((result,) =>
    result.ok
      ? { ok: true, data: { provider: result.data.provider ?? options.provider, }, }
      : result
  );
}

/**
 * @param options - provider name, token and API base.
 * @returns success once the stored key is gone.
 */
export function deleteByokKey(options: ByokOptions & { provider: string },): Promise<HeadlessResult<true>> {
  return call<true>(`/api/v1/user-api-keys/${encodeURIComponent(options.provider,)}`, {
    ...options,
    method: "DELETE",
  },);
}
