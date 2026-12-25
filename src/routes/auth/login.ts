// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { createHash, } from "node:crypto";
import { getDummyPasswordHash, verifyPassword, } from "../../auth/password";
import type { Config, } from "../../config/schema";
import { ensureActorKey, getSmk, isEncryptionEnabled, } from "../../crypto";
import { UserRole, UserStatus, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import type { TranslatorFn, } from "../../i18n/types";
import { getOrCreateSoloUserForAuth, } from "../../middleware/auth";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { MAX_CREDENTIAL_LENGTH, } from "../../validation/schemas/auth";
import { forbiddenResponse, HttpStatus, jsonError, } from "../http-utils";
import { createSessionAndCookie, } from "./session";
import {
  demoLoginLimiter,
  errorResponse,
  getClientIp,
  loginLimiter,
  parseCredentials,
  rateLimitResponse,
} from "./shared";

/**
 * @param request
 * @param database
 * @param config
 * @param t
 * @param peerIp
 * @param limiter Optional per-call limiter override (tests); defaults to the
 *   module singleton.
 * @returns the login response, redirecting to the app on success
 */
async function handleLogin(
  request: Request,
  database: Kysely<DB>,
  config: Config,
  t?: TranslatorFn,
  peerIp?: string | null,
  limiter: RateLimiter = loginLimiter,
  verify: typeof verifyPassword = verifyPassword,
): Promise<Response> {
  const ip = getClientIp(request, config, peerIp ?? null,);
  // IP bucket is spent first: malformed bodies must never bypass the gate.
  // BUG-429-responses-omit-retry-after-and-x-ratelimit-headers: emit
  // X-RateLimit-* + Retry-After so well-behaved clients back off correctly.
  const ipKey = `ip:${ip}`;
  const loginLimit = limiter.consume(ipKey,);
  if (!loginLimit.allowed) {
    return rateLimitResponse({
      request,
      limit: loginLimit,
      t,
      fallbackMessage: "Too many attempts. Try again later.",
    },);
  }

  const formData = await parseCredentials(request,);

  if (!formData) {
    return jsonError({ message: "errors.badRequest", status: HttpStatus.BadRequest, t, },);
  }

  const username = formData.get("username",)?.trim();
  const password = formData.get("password",);
  if (!username || !password) {
    return errorResponse(
      request,
      HttpStatus.Unauthorized,
      "errors.missingField",
      t,
      "Username and password are required.",
    );
  }

  // Bound the input before hashing: argon2 cost grows with the password and a
  // multi-MB body would otherwise burn CPU per attempt.
  if (username.length > MAX_CREDENTIAL_LENGTH || password.length > MAX_CREDENTIAL_LENGTH) {
    return errorResponse(request, HttpStatus.BadRequest, "errors.badRequest", t, "Credentials are too long.",);
  }

  // R2: rotating source IPs must not renew the budget for one account.
  // Digest keeps the account name out of limiter keys; both bucket families
  // share the injected limiter under distinct prefixes.
  const accountDigest = createHash("sha256",)
    .update(username.toLowerCase(),)
    .digest("hex",)
    .slice(0, 32,);

  const accountKey = `account:${accountDigest}`;
  const accountLimit = limiter.peek(accountKey,);
  if (!accountLimit.allowed) {
    limiter.refund(ipKey,);
    return rateLimitResponse({
      request,
      limit: accountLimit,
      t,
      fallbackMessage: "Too many attempts for this account. Try again later.",
    },);
  }

  limiter.record(accountKey,);

  const user = await database
    .selectFrom("users",)
    .select(["id", "username", "secret_hash", "role", "status", "display_name",],)
    .where("username", "=", username,)
    .executeTakeFirst();

  if (!user) {
    // Timing equalisation: an unknown username must cost the same argon2
    // verify as a wrong password, or response timing enumerates accounts.
    await verify(password, await getDummyPasswordHash(),);
    return errorResponse(
      request,
      HttpStatus.Unauthorized,
      "auth.invalidCredentials",
      t,
      "Invalid username or password.",
    );
  }

  if (user.status === UserStatus.Disabled || user.status === UserStatus.Deactivated) {
    // AC10 enumeration-safe: identical message and status shape as
    // unknown-user and wrong-password failures so account state is not
    // observable through the login endpoint.
    await verify(password, await getDummyPasswordHash(),);
    return errorResponse(
      request,
      HttpStatus.Unauthorized,
      "auth.invalidCredentials",
      t,
      "Invalid username or password.",
    );
  }

  if (!user.secret_hash) {
    await verify(password, await getDummyPasswordHash(),);
    return errorResponse(
      request,
      HttpStatus.Unauthorized,
      "auth.invalidCredentials",
      t,
      "Invalid username or password.",
    );
  }

  const passwordValid = await verify(password, user.secret_hash,);
  if (!passwordValid) {
    return errorResponse(
      request,
      HttpStatus.Unauthorized,
      "auth.invalidCredentials",
      t,
      "Invalid username or password.",
    );
  }

  if (isEncryptionEnabled()) {
    const smk = getSmk()!;
    await ensureActorKey({ database, actorId: user.id, smk, },);
  }

  return createSessionAndCookie(request, database, config, user.id, user.role, ip, t,);
}

/**
 * @param request
 * @param database
 * @param config
 * @param t
 * @param peerIp
 * @param limiter Optional per-call limiter override (tests); defaults to the
 *   module singleton.
 * @returns the demo-login response, redirecting to the app on success
 */
async function handleDemoLogin(
  request: Request,
  database: Kysely<DB>,
  config: Config,
  t?: TranslatorFn,
  peerIp?: string | null,
  limiter: RateLimiter = demoLoginLimiter,
): Promise<Response> {
  // RA-15: demo login grants the admin-equivalent solo role. In required
  // mode no anonymous caller may mint that session, on either route prefix.
  if (config.auth.required) {
    return forbiddenResponse(undefined, t,);
  }

  // Solo mode auto-authenticates every request as the solo user
  // (authenticate.ts solo fallback), so entering via demo needs no session.
  // Without a JWT secret the session creator cannot sign one; redirect
  // instead of failing the entry point. Required mode is refused above.
  // ponytail: stateless redirect; mint a real session once a persisted
  // auto-generated JWT secret exists.
  if (!config.auth.jwtSecret) {
    return new Response("OK", {
      status: HttpStatus.OK,
      headers: { "HX-Redirect": "/views/chat", },
    },);
  }

  const ip = getClientIp(request, config, peerIp ?? null,);
  // BUG-demo-login-endpoint-bypasses-rate-limiter: enforce the same per-IP
  // gate as /api/auth/login. Without this, an attacker can spam session
  // creation (one DB row per request) and exhaust the sessions table.
  const demoLimit = limiter.consume(ip,);
  if (!demoLimit.allowed) {
    return rateLimitResponse({
      request,
      limit: demoLimit,
      t,
      fallbackMessage: "Too many attempts. Try again later.",
    },);
  }

  const soloUser = await getOrCreateSoloUserForAuth(database, config.auth.demoUsername,);
  if (!soloUser) {
    return jsonError({
      message: "errors.serverError",
      status: HttpStatus.InternalServerError,
      t,
    },);
  }

  if (isEncryptionEnabled()) {
    const smk = getSmk()!;
    await ensureActorKey({ database, actorId: soloUser.id, smk, },);
  }

  // Sessions now go through the shared creator: the demo user gains the same
  // maxSessionsPerUser eviction as every other account (previously demo
  // session rows grew unbounded).
  return createSessionAndCookie(request, database, config, soloUser.id, UserRole.Solo, ip, t,);
}

export { handleDemoLogin, handleLogin, };
