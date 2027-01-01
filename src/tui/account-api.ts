// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 400
// Single TUI account HTTP client surface; profile, session and password endpoints share one Result/fetch seam.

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
import type { FetchFailure, } from "../utils/safe-fetch/types";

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
 * Server reasons are untrusted text: strip markup, bound length, and redact
 * the submitted secret before it can reach an overlay.
 */
function sanitizeReason(text: string, secret?: string | readonly string[],): string | undefined {
  let value = text.replace(/<[^>]*>/g, "",).replace(/\s+/g, " ",).trim().replace(/otpauth:\/\/\S+/g, "[redacted]",);
  for (const item of secret === undefined ? [] : Array.isArray(secret,) ? secret : [secret,]) {
    if (item) { value = value.split(item,).join("[redacted]",); }
  }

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

  return undefined;
}

/**
 * Map a refusal to text. 401 / 403 / 429 stay status-only; other statuses
 * use the server's own reason when it supplied one.
 * @param status - HTTP status, when the server answered
 * @param fallback - message for 401 / network failures
 */
function failure<T,>(
  status: number | undefined,
  fallback: string,
  reason?: string,
  secret?: string | readonly string[],
): AccountResult<T> {
  if (status === 401) { return { ok: false, error: fallback, status, }; }
  if (status === 403) { return { ok: false, error: "sign in required", status, }; }
  if (status === 429) { return { ok: false, error: "Too many attempts — try again later", status, }; }
  const message = sanitizeReason(reason ?? "", secret,) ??
    (status !== undefined ? `HTTP ${status}` : fallback);

  return { ok: false, error: message, status, };
}

interface CallOptions {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  fallback: string;
  parseJson?: boolean;
  redact?: string | readonly string[];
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
      includeErrorBody: true,
      handle401: false,
    },);

    return result.ok
      ? { ok: true, data: result.data, }
      : failure(result.status, options.fallback, serverReason(result.error,), options.redact,);
  } catch {
    return { ok: false, error: options.fallback, };
  }
}

/** Claim the local bootstrap solo account (loopback-only server gate). */
export async function claimSoloAccount(options: {
  username: string;
  password: string;
},): Promise<AccountResult<{ userId: string; username: string; displayName: string; role: string }>> {
  try {
    const result = await _fetch<
      {
        ok?: boolean;
        userId?: string;
        username?: string;
        displayName?: string;
        role?: string;
        message?: string;
        error?: string;
      }
    >(
      `${API_BASE}/api/v1/auth/claim-solo`,
      {
        method: "POST",
        body: { username: options.username, password: options.password, },
        parseJson: true,
        includeErrorBody: true,
        handle401: false,
      },
    );

    if (!result.ok) {
      return failure(result.status, "Claim failed.", serverReason(result.error,), options.password,);
    }

    return {
      ok: true,
      data: {
        userId: result.data.userId ?? "",
        username: result.data.username ?? options.username,
        displayName: result.data.displayName ?? options.username,
        role: result.data.role ?? "admin",
      },
    };
  } catch {
    return { ok: false, error: "Claim failed", };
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

/** @param sessionToken - bearer token */
export async function listUserKeyProviders(
  sessionToken: string | undefined,
): Promise<AccountResult<string[]>> {
  const result = await call<{ providers: string[] }>(
    "/user-api-keys/providers",
    sessionToken,
    { fallback: "Could not load providers", },
  );

  if (!result.ok) { return result; }
  return { ok: true, data: Array.isArray(result.data?.providers,) ? result.data.providers : [], };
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
    redact: options.apiKey,
  },);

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

/** One row of GET /auth/factors — kind/target/verification only, never secrets. */
export interface AuthFactor {
  factorId: string;
  kind: string;
  target?: string | null;
  verifiedAt?: number | null;
  createdAt?: number;
}

/** @param sessionToken - bearer token */
export async function listAuthFactors(
  sessionToken: string | undefined,
): Promise<AccountResult<AuthFactor[]>> {
  const result = await call<AuthFactor[] | { factors: AuthFactor[] }>(
    "/auth/factors",
    sessionToken,
    { fallback: "Could not load sign-in factors", },
  );

  if (!result.ok) { return result; }
  return { ok: true, data: Array.isArray(result.data,) ? result.data : result.data?.factors ?? [], };
}

/** Enroll a delivery (email/messenger) factor; verify it via challenge + code. */
export function enrollDeliveryFactor(options: {
  sessionToken: string | undefined;
  kind: string;
  target: string;
},): Promise<AccountResult<{ factorId: string }>> {
  return call<{ factorId: string }>("/auth/factors", options.sessionToken, {
    method: "POST",
    body: { kind: options.kind, target: options.target, },
    fallback: "Could not enroll factor",
    redact: [options.target,],
  },);
}

/** Issue a delivery challenge for an enrolled factor. */
export function challengeDeliveryFactor(options: {
  sessionToken: string | undefined;
  factorId: string;
  channel: string;
  destination: string;
  purpose: string;
},): Promise<AccountResult<{ challengeId: string; expiresAt: number }>> {
  return call<{ challengeId: string; expiresAt: number }>("/auth/factors/challenge", options.sessionToken, {
    method: "POST",
    body: {
      factorId: options.factorId,
      channel: options.channel,
      destination: options.destination,
      purpose: options.purpose,
    },
    fallback: "Could not send verification code",
    redact: [options.destination,],
  },);
}

/** Verify a delivery enrollment code against a challenge. */
export function verifyEnroll(options: {
  sessionToken: string | undefined;
  challengeId: string;
  code: string;
  purpose: string;
},): Promise<AccountResult<{ verified?: boolean }>> {
  return call<{ verified?: boolean }>("/auth/factors/verify", options.sessionToken, {
    method: "POST",
    body: { challengeId: options.challengeId, code: options.code, purpose: options.purpose, },
    fallback: "Verification failed",
    redact: [options.code, options.challengeId,],
  },);
}

/** Mint an unconfirmed TOTP factor. Secret/URI are returned once — callers must not log them. */
export async function enrollTotp(
  sessionToken: string | undefined,
): Promise<AccountResult<{ factorId: string; secret: string; otpauthUri: string }>> {
  const result = await call<{ factorId: string; secret: string; otpauthUri: string }>(
    "/auth/factors/totp/enroll",
    sessionToken,
    { method: "POST", body: {}, fallback: "Could not start TOTP enrollment", },
  );

  if (!result.ok) { return result; }
  return {
    ok: true,
    data: {
      factorId: result.data?.factorId ?? "",
      secret: result.data?.secret ?? "",
      otpauthUri: result.data?.otpauthUri ?? "",
    },
  };
}

/** Confirm a TOTP enrollment with its first code; recovery codes are returned once. */
export async function confirmTotp(options: {
  sessionToken: string | undefined;
  factorId: string;
  code: string;
},): Promise<AccountResult<{ verified: boolean; recoveryCodes: string[] }>> {
  const result = await call<{ verified: boolean; recoveryCodes: string[] }>(
    "/auth/factors/totp/confirm",
    options.sessionToken,
    {
      method: "POST",
      body: { factorId: options.factorId, code: options.code, },
      fallback: "TOTP confirmation failed",
      redact: [options.code,],
    },
  );

  if (!result.ok) { return result; }
  return {
    ok: true,
    data: {
      verified: result.data?.verified ?? false,
      recoveryCodes: Array.isArray(result.data?.recoveryCodes,) ? result.data.recoveryCodes : [],
    },
  };
}

/** Disable a TOTP factor: verifies a current code (purpose `disable`), then the server deletes it. */
export async function disableTotp(options: {
  sessionToken: string | undefined;
  factorId: string;
  code: string;
},): Promise<AccountResult<true>> {
  const result = await call<{ disabled?: boolean }>("/auth/factors/totp/verify", options.sessionToken, {
    method: "POST",
    body: { factorId: options.factorId, code: options.code, purpose: "disable", },
    fallback: "Could not disable TOTP",
    redact: [options.code,],
  },);

  return result.ok ? { ok: true, data: true, } : result;
}

/** Delete one of the caller's own factors (foreign/unknown ids 404 server-side). */
export function deleteAuthFactor(options: {
  sessionToken: string | undefined;
  factorId: string;
},): Promise<AccountResult<{ ok: true }>> {
  return call<{ ok: true }>(
    `/auth/factors/${encodeURIComponent(options.factorId,)}`,
    options.sessionToken,
    { method: "DELETE", fallback: "Could not delete factor", },
  );
}

/** Change password for a signed-in session; other sessions are revoked server-side. */
export function changePassword(options: {
  sessionToken: string | undefined;
  currentPassword: string;
  newPassword: string;
},): Promise<AccountResult<{ ok: true }>> {
  return call<{ ok: true }>("/auth/password/change", options.sessionToken, {
    method: "POST",
    body: { currentPassword: options.currentPassword, newPassword: options.newPassword, },
    fallback: "Current password is incorrect",
    redact: [options.currentPassword, options.newPassword,],
  },);
}

/** Request a password-reset email (public; the server must not reveal account existence). */
export function requestPasswordReset(email: string,): Promise<AccountResult<{ ok?: boolean }>> {
  return call<{ ok?: boolean }>("/auth/password/forgot", undefined, {
    method: "POST",
    body: { email, },
    fallback: "Could not request password reset",
    redact: [email,],
  },);
}

/** Reset password with a mailed token; revokes ALL sessions server-side. */
export function resetPassword(options: {
  token: string;
  newPassword: string;
},): Promise<AccountResult<{ ok?: boolean }>> {
  return call<{ ok?: boolean }>("/auth/password/reset", undefined, {
    method: "POST",
    body: { token: options.token, password: options.newPassword, },
    fallback: "Password reset failed",
    redact: [options.token, options.newPassword,],
  },);
}

/** Request an email-verification message for the given address. */
export function requestEmailVerify(options: {
  sessionToken?: string | undefined;
  email: string;
},): Promise<AccountResult<{ ok?: boolean }>> {
  return call<{ ok?: boolean }>("/auth/email/verify/request", options.sessionToken, {
    method: "POST",
    body: { email: options.email, },
    fallback: "Could not request email verification",
    redact: [options.email,],
  },);
}

/** Request a recovery-email change; the token is delivered to the NEW address (server-side). */
export function changeEmailRequest(options: {
  sessionToken: string | undefined;
  newEmail: string;
},): Promise<AccountResult<{ ok: true }>> {
  return call<{ ok: true }>("/auth/email/change/request", options.sessionToken, {
    method: "POST",
    body: { newEmail: options.newEmail, },
    fallback: "Could not request recovery email change",
    redact: [options.newEmail,],
  },);
}

/** Confirm a recovery-email change with the token sent to the new address. */
export function changeEmailConfirm(options: {
  sessionToken: string | undefined;
  token: string;
},): Promise<AccountResult<{ ok: true }>> {
  return call<{ ok: true }>("/auth/email/change/confirm", options.sessionToken, {
    method: "POST",
    body: { token: options.token, },
    fallback: "Recovery email change failed",
    redact: [options.token,],
  },);
}
