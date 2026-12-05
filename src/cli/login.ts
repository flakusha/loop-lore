// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Headless login/whoami/logout. The login route answers with a redirect and a
 * `ll_token` cookie, not a JSON token, so the client takes the cookie and
 * verifies it against `/api/v1/auth/me` before storing it.
 */

import { EventEmitter, } from "node:events";
import { createInterface, } from "node:readline";

import { clearSessionToken, readSessionToken, writeSessionToken, } from "../auth/session-token";
// hint: Logic changed on both sides. Requires understanding intent of each change.
import { findConfigFile, } from "../config/load/fs";
import { safeJsonParse, } from "../utils";
import { resolveApiBase, } from "../utils/api-base";
import type { HeadlessResult, } from "./headless";

/** The identity fields `/api/v1/auth/me` actually returns. */
export interface LoginUser {
  id: string;
  username: string;
  display_name?: string;
  role?: string;
  created_at?: string;
  last_seen_at?: string;
}

/** Optional HTTP base and explicit token for every auth call. */
export interface AuthOptions {
  apiBase?: string;
  token?: string;
}

type FetchFn = typeof fetch;
let _fetch: FetchFn = fetch;

/**
 * Swap the HTTP client (tests only).
 * @param fn - replacement for global fetch.
 */
export function setLoginFetch(fn: FetchFn,): void {
  _fetch = fn;
}

/**
 * @param response - non-2xx response.
 * @param fallback - message prefix when the server sent no error field.
 * @param authHint - append the actionable next step for 401/no-token failures.
 * @returns a result carrying the server's error without any credential.
 */
async function failure(response: Response, fallback: string, authHint = false,): Promise<HeadlessResult<never>> {
  const text = await response.text().catch(() => "");
  const parsed = safeJsonParse<{ error?: string }>(text,);
  const message = parsed.ok && parsed.value.error ? parsed.value.error : fallback;
  const hint = authHint ? " — hint: run 'lolo login'" : "";
  return { ok: false, error: `${message} (HTTP ${response.status})${hint}`, status: response.status, };
}

/**
 * @param response - successful login response.
 * @returns the `ll_token` cookie value, if present.
 */
function tokenFromCookie(response: Response,): string | undefined {
  const cookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie.call(response.headers,)
    : [response.headers.get("set-cookie",) ?? "",];

  for (const raw of cookies) {
    const match = /(?:^|,\s*)ll_token=([^;]+)/.exec(raw,);
    if (match?.[1]) { return match[1]; }
  }

  return undefined;
}

/** Minimal stdin seam: readline enables raw mode only when the input is a TTY. */
type PasswordInput = NodeJS.ReadableStream & {
  isTTY?: boolean;
  setRawMode?: (mode: boolean,) => unknown;
};

/**
 * Read a secret without echoing it. A TTY gets readline raw mode (echo off);
 * piped stdin keeps the muted output stream. The prompt goes to stdout.
 * @param input - secret source, stdin by default.
 * @returns the typed password.
 */
export async function promptPassword(input: PasswordInput = process.stdin,): Promise<string> {
  // TTY mode attaches resize listeners, so the muted sink must be an emitter.
  const muted = Object.assign(new EventEmitter(), { write: () => false, },) as unknown as NodeJS.WritableStream;
  const rl = createInterface({ input, output: muted, terminal: Boolean(input.isTTY,), },);
  process.stdout.write("Password: ",);
  const answer = await new Promise<string>((resolve,) => rl.question("", resolve,));
  rl.close();
  process.stdout.write("\n",);
  return answer;
}

/**
 * @param base - API base URL.
 * @param token - Bearer token to verify.
 * @returns the authenticated user's profile.
 */
async function fetchMe(base: string, token: string | undefined,): Promise<HeadlessResult<LoginUser>> {
  let response: Response;
  try {
    response = await _fetch(`${base}/api/v1/auth/me`, {
      headers: token
        ? { Accept: "application/json", Authorization: `Bearer ${token}`, }
        : { Accept: "application/json", },
      signal: AbortSignal.timeout(30_000,),
    },);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  if (!response.ok) { return failure(response, "Authentication check failed", true,); }
  const parsed = safeJsonParse<LoginUser>(await response.text(),);
  return parsed.ok
    ? { ok: true, data: parsed.value, }
    : { ok: false, error: "Response body is not valid JSON", status: response.status, };
}

/**
 * Log in, verify the minted token, and persist it for later CLI calls.
 * @param options - username, password (prompted when absent), optional API base.
 * @returns the authenticated user, or an error that never contains the password/token.
 */
export async function login(options: {
  username: string;
  password?: string;
  apiBase?: string;
},): Promise<HeadlessResult<LoginUser>> {
// hint: Logic changed on both sides. Requires understanding intent of each change.
  const base = resolveApiBase(DEFAULT_API_BASE, options.apiBase,);
  const password = options.password ?? await promptPassword();
  let response: Response;
  try {
    response = await _fetch(`${base}/api/v1/auth/login`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", },
      body: new URLSearchParams({ username: options.username, password, },).toString(),
      signal: AbortSignal.timeout(30_000,),
    },);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  if (!response.ok) { return failure(response, "Login failed",); }
  const token = tokenFromCookie(response,);
  if (!token) {
    return { ok: false, error: "Login response did not contain a session token", status: response.status, };
  }

  const me = await fetchMe(base, token,);
  if (!me.ok) { return me; }

  try {
    writeSessionToken(token,);
  } catch (error: unknown) {
    return { ok: false, error: `Could not store session token: ${(error as Error).message}`, };
  }

  return { ok: true, data: me.data, };
}

/**
 * @param options - optional API base and explicit token (stored token otherwise).
 * @returns the current user's profile.
 */
export function whoami(options: AuthOptions = {},): Promise<HeadlessResult<LoginUser>> {
// hint: Logic changed on both sides. Requires understanding intent of each change.
  return fetchMe(resolveApiBase(DEFAULT_API_BASE, options.apiBase,), options.token ?? readSessionToken(),);
}

/**
 * @param options - optional API base and explicit token (stored token otherwise).
 * @returns success once the server session is revoked and no token remains,
 *   or an error naming a failed revoke or a config override we will not rewrite.
 */
export async function logout(options: AuthOptions = {},): Promise<HeadlessResult<true>> {
  const token = options.token ?? readSessionToken();
  if (token) {
    let response: Response;
    try {
// hint: Logic changed on both sides. Requires understanding intent of each change.
      response = await _fetch(`${resolveApiBase(DEFAULT_API_BASE, options.apiBase,)}/api/v1/auth/logout`, {
        method: "POST",
        headers: { Accept: "application/json", Authorization: `Bearer ${token}`, },
        signal: AbortSignal.timeout(30_000,),
      },);
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : String(error,), };
    }

    // The route answers with an empty 200; there is no body to parse.
    if (!response.ok) { return failure(response, "Logout failed",); }
  }

  try {
    clearSessionToken();
  } catch (error: unknown) {
    return { ok: false, error: `Could not clear session token: ${(error as Error).message}`, };
  }

  if (readSessionToken() !== undefined) {
    const configPath = findConfigFile(process.cwd(),)?.path ?? "config.toml";
    return {
      ok: false,
      error:
        `[tui].sessionToken is set in ${configPath}; remove it to log out (CLI will not rewrite TOML) — or pass --token with the current token`,
    };
  }

  return { ok: true, data: true, };
}
