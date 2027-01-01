// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TOTP authenticator factor routes (Tier 1 item 1.8).
 *
 *   POST /api/auth/factors/totp/enroll  — mint a factor; secret + otpauth URI once
 *   POST /api/auth/factors/totp/confirm — first code activates; recovery codes once
 *   POST /api/auth/factors/totp/verify  — login/stepup elevation, or disable
 *
 * No response after enrollment carries the shared secret. Login/stepup
 * verification re-signs the session JWT with `amr: ["mfa-totp"]`, exactly
 * like the issued-code verify path.
 */
import {
  confirmTotpFactor,
  disableTotpFactor,
  enrollTotpFactor,
  verifyTotpFactor,
} from "../../auth/factors/totp-enrollment";
import type { ChallengeError, } from "../../auth/factors/types";
import type { Config, } from "../../config/schema";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { can, } from "../../users/permissions";
import { notFound, unauthorized, } from "../../validation/middleware";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { enrollLimiter, verifyLimiter, } from "./shared";
import type { HandleOpts, } from "./types";
import { elevateSessionWithMfa, MFA_VERIFY_PERMISSION, } from "./verify";

/** TOTP verify purposes: login/stepup elevate the session; disable deletes the factor. */
export type TotpVerifyPurpose = "login" | "stepup" | "disable";

/**
 * The master secret TOTP secrets seal under, or null when unconfigured.
 * @param config Server config.
 * @returns `config.byoKey.encryptionKey` when set, else null.
 */
function totpEncryptionKey(config: Config,): string | null {
  const key = config.byoKey?.encryptionKey;
  return typeof key === "string" && key !== "" ? key : null;
}

/**
 * Map a factor-service failure onto the shared error envelope.
 * @param error Typed service error.
 * @returns HTTP error response (404 not found / 410 consumed / 401 invalid).
 */
function failureResponse(error: ChallengeError,): Response {
  if (error.code === "not_found") { return notFound("Not found",); }
  const status = error.code === "consumed" ? HttpStatus.Gone : HttpStatus.Unauthorized;
  return jsonError({ message: error.message, status, },);
}

/** 503 when no sealing key is configured — enrollment fails closed, never plaintext. */
function keyMissingResponse(): Response {
  return jsonError({
    message: "Authenticator factors are unavailable — try again shortly",
    status: HttpStatus.ServiceUnavailable,
  },);
}

/** Options for {@link handleTotpEnrollFactor}. */
export interface TotpEnrollOptions {
  database: HandleOpts["database"];
  config: Config;
  userId: string | null;
  sessionId: string | null;
  limiter?: RateLimiter;
}

/**
 * Enroll an unconfirmed TOTP factor for the authenticated caller.
 * @param options Database, config, derived identity, enroll limiter.
 * @returns `{ factorId, secret, otpauthUri }` — the only response carrying the secret.
 */
export async function handleTotpEnrollFactor(options: TotpEnrollOptions,): Promise<Response> {
  const { database, config, userId, sessionId, limiter = enrollLimiter, } = options;
  if (!userId || !sessionId) { return unauthorized(); }
  const encryptionKey = totpEncryptionKey(config,);
  if (encryptionKey === null) { return keyMissingResponse(); }

  if (!limiter.consume(`mfa-enroll:${userId}`,).allowed) {
    return jsonError({
      message: "Too many enrollment attempts — try again shortly",
      status: HttpStatus.TooManyRequests,
    },);
  }

  const enrolled = await enrollTotpFactor({ database, userId, encryptionKey, account: userId, },);
  return jsonResponse({ factorId: enrolled.factorId, secret: enrolled.secret, otpauthUri: enrolled.otpauthUri, },);
}

/** Options for {@link handleTotpConfirmFactor}. */
export interface TotpConfirmOptions {
  database: HandleOpts["database"];
  config: Config;
  userId: string | null;
  sessionId: string | null;
  factorId: string;
  code: string;
  limiter?: RateLimiter;
  now?: () => number;
}

/**
 * Confirm enrollment: a valid first code activates the factor and mints
 * the one-time recovery codes. The response never carries the secret.
 * @param options Database, config, identity, factor, code, verify limiter, clock.
 * @returns `{ verified: true, recoveryCodes }`, or a typed error response.
 */
export async function handleTotpConfirmFactor(options: TotpConfirmOptions,): Promise<Response> {
  const { database, config, userId, sessionId, factorId, code, limiter = verifyLimiter, now, } = options;
  if (!userId || !sessionId) { return unauthorized(); }
  const encryptionKey = totpEncryptionKey(config,);
  if (encryptionKey === null) { return keyMissingResponse(); }

  if (!limiter.consume(`mfa-totp-verify:${userId}`,).allowed) {
    return jsonError({
      message: "Too many verification attempts — try again shortly",
      status: HttpStatus.TooManyRequests,
    },);
  }

  const confirmed = await confirmTotpFactor({
    database,
    userId,
    factorId,
    code,
    encryptionKey,
    ...(now === undefined ? {} : { now, }),
  },);

  if (!confirmed.ok) { return failureResponse(confirmed.error,); }

  return jsonResponse({ verified: true, recoveryCodes: confirmed.value.recoveryCodes, },);
}

/** Options for {@link handleTotpVerifyFactor}. */
export interface TotpVerifyOptions {
  database: HandleOpts["database"];
  config: Config;
  userId: string | null;
  sessionId: string | null;
  userRole: string | null;
  factorId: string;
  code: string;
  purpose: TotpVerifyPurpose;
  limiter?: RateLimiter;
  now?: () => number;
}

/**
 * Verify a TOTP (or recovery) code. `login`/`stepup` re-sign the session
 * JWT with `amr: ["mfa-totp"]`; `disable` deletes the factor, but only
 * after the code verified — a wrong code leaves the factor untouched.
 * @param options Database, config, identity, factor, code, purpose, limiter, clock.
 * @throws {Error} When the JWT secret is missing at elevation or signing fails.
 * @returns The elevated-session response, `{ disabled: true }`, or a typed error.
 */
export async function handleTotpVerifyFactor(options: TotpVerifyOptions,): Promise<Response> {
  const {
    database,
    config,
    userId,
    sessionId,
    userRole,
    factorId,
    code,
    purpose,
    limiter = verifyLimiter,
    now = Date.now,
  } = options;

  if (!userId || !sessionId) { return unauthorized(); }
  if (!can(userRole, MFA_VERIFY_PERMISSION,)) {
    return jsonError({ message: "Forbidden", status: HttpStatus.Forbidden, },);
  }

  const encryptionKey = totpEncryptionKey(config,);
  if (encryptionKey === null) { return keyMissingResponse(); }

  if (!limiter.consume(`mfa-totp-verify:${userId}`,).allowed) {
    return jsonError({
      message: "Too many verification attempts — try again shortly",
      status: HttpStatus.TooManyRequests,
    },);
  }

  if (purpose === "disable") {
    const disabled = await disableTotpFactor({ database, userId, factorId, code, encryptionKey, now, },);
    if (!disabled.ok) { return failureResponse(disabled.error,); }
    return jsonResponse({ disabled: true, },);
  }

  const verified = await verifyTotpFactor({ database, userId, factorId, code, encryptionKey, now, },);
  if (!verified.ok) { return failureResponse(verified.error,); }

  return elevateSessionWithMfa({
    database,
    config,
    userId,
    sessionId,
    method: "mfa-totp",
    now,
  },);
}
