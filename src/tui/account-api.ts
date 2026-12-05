// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI account + BYOK HTTP layer.
 *
 * Login is the one call that does not use the bearer token: the server returns
 * the JWT ONLY in `Set-Cookie: ll_token=…`, with a plain "OK" body. Everything
 * else here uses the same `{ sessionToken }` safeFetch auth as the other TUI
 * surfaces. Failure text is built from status codes only — no response body is
 * rendered, so a password or key can never be echoed into a status line.
 */

import { safeFetch as _realFetch, } from "../utils";

import { API_BASE, } from "./chat";

/** Result shape shared by every account call. */
export type AccountResult<T,> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };

/** The slice of GET /auth/me the settings overlay shows. */
export interface SessionUser {
  id: string;
  username: string;
  display_name?: string | null;
  role: string;
}

/** One row of GET /user-api-keys — the server never returns the secret. */
export interface StoredKey {
  provider_name: string;
  created_at?: string | null;
  updated_at?: string | null;
}

let _fetch = _realFetch;

/** @param fn - replacement for the real `safeFetch` (test seam) */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/**
 * Pull the JWT out of a combined Set-Cookie header.
 * @param header - the header value (may carry several cookies)
 * @returns the `ll_token` value, or undefined
 */
export function llTokenFromCookies(header: string,): string | undefined {
  return header.match(/(?:^|[;,\s])ll_token=([^;,]+)/,)?.[1];
}

/**
 * Status-only error text: never include the response body (it may carry a
 * rejected secret) or the exception message (it may carry the request URL).
 * @param status - HTTP status, when the server answered
 * @param fallback - message for 401 / network failures
 */
function failure<T,>(status: number | undefined, fallback: string,): AccountResult<T> {
  if (status === 401) { return { ok: false, error: fallback, status, }; }
  if (status === 403) { return { ok: false, error: "sign in required", status, }; }
  if (status === 429) { return { ok: false, error: "Too many attempts — try again later", status, }; }
  return { ok: false, error: status !== undefined ? `HTTP ${status}` : fallback, status, };
}

interface CallOptions {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  fallback: string;
  parseJson?: boolean;
}

/** One authenticated call under /api/v1. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  options: CallOptions,
): Promise<AccountResult<T>> {
  try {
    const result = await _fetch<T>(`${API_BASE}/api/v1${path}`, {
      method: options.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: options.body,
      parseJson: options.parseJson,
      handle401: false,
    },);

    return result.ok
      ? { ok: true, data: result.data, }
      : failure(result.status, options.fallback,);
  } catch {
    return { ok: false, error: options.fallback, };
  }
}

/**
 * POST form credentials; the token arrives in the response cookie.
 * @param options - account name and secret (sent only in the request body)
 */
export async function login(options: {
  username: string;
  password: string;
},): Promise<AccountResult<{ token: string }>> {
  try {
    const result = await _fetch<string>(`${API_BASE}/api/v1/auth/login`, {
      method: "POST",
      body: new URLSearchParams({
        username: options.username,
        password: options.password,
      },).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded", },
      parseJson: false,
      handle401: false,
    },);

    if (!result.ok) { return failure(result.status, "Invalid username or password.",); }

    const token = llTokenFromCookies(result.headers?.get("set-cookie",) ?? "",);
    return token
      ? { ok: true, data: { token, }, }
      : { ok: false, error: "Sign-in response had no session token", };
  } catch {
    return { ok: false, error: "Sign-in failed", };
  }
}

/**
 * Verify the stored token and fetch the signed-in profile.
 * @param sessionToken - bearer token
 */
export function loadMe(sessionToken: string | undefined,): Promise<AccountResult<SessionUser>> {
  return call<SessionUser>("/auth/me", sessionToken, { fallback: "Session expired — sign in again", },);
}

/**
 * Revoke the server session. The route answers 200 with an empty body, so
 * JSON parsing is disabled for this call only.
 * @param sessionToken - bearer token whose server-side session is revoked
 */
export async function logout(sessionToken: string | undefined,): Promise<AccountResult<true>> {
  const result = await call<unknown>("/auth/logout", sessionToken, {
    method: "POST",
    fallback: "Sign-out failed",
    parseJson: false,
  },);

  return result.ok ? { ok: true, data: true, } : result;
}

/** @param sessionToken - bearer token */
export async function listUserKeys(
  sessionToken: string | undefined,
): Promise<AccountResult<StoredKey[]>> {
  const result = await call<StoredKey[] | { data: StoredKey[] }>(
    "/user-api-keys",
    sessionToken,
    { fallback: "Could not load API keys", },
  );

  if (!result.ok) { return result; }
  return {
    ok: true,
    data: Array.isArray(result.data,) ? result.data : result.data?.data ?? [],
  };
}

/**
 * Store or replace a provider's encrypted key. The secret goes only in the
 * POST body; success text names the provider, never the key.
 */
export async function addUserKey(options: {
  provider: string;
  apiKey: string;
  sessionToken: string | undefined;
},): Promise<AccountResult<true>> {
  const result = await call<true>("/user-api-keys", options.sessionToken, {
    method: "POST",
    body: {
      name: options.provider,
      provider: options.provider,
      api_key: options.apiKey,
    },
    fallback: "Could not save API key",
  },);

  if (!result.ok && result.status === 400) {
    return {
      ok: false,
      error: "Unknown provider — check F7 → Models for configured names",
      status: 400,
    };
  }

  return result;
}

/** @param options - provider whose key is deleted, plus the bearer token */
export function deleteUserKey(options: {
  provider: string;
  sessionToken: string | undefined;
},): Promise<AccountResult<true>> {
  return call<true>(
    `/user-api-keys/${encodeURIComponent(options.provider,)}`,
    options.sessionToken,
    { method: "DELETE", fallback: "Could not delete API key", },
  );
}
