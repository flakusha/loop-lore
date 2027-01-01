// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { signJwt, } from "../../auth/jwt";
import type { Config, } from "../../config/schema";
import { UserRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { isLocale, } from "../../i18n/locale-registry";
import type { TranslatorFn, } from "../../i18n/types";
import { jsonParseOr, uid, } from "../../utils";
import { notFound, unauthorized, } from "../../validation/middleware";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import {
  COOKIE_PATH,
  setTokenCookie,
  TOKEN_COOKIE,
} from "./shared";

const LOCALE_COOKIE = "ll_locale";
const LOCALE_COOKIE_MAX_AGE = 31_536_000;

/**
 * Set-Cookie value for the UI-locale pin: an explicit supported locale is
 * pinned, while auto/absent clears the cookie so SSR re-negotiates from
 * Accept-Language on the next request.
 * @param stored - value of `users.settings.locale`
 * @returns the Set-Cookie header value
 */
function localeCookie(stored: unknown,): string {
  const pinned = typeof stored === "string" && isLocale(stored,) ? stored : null;
  return pinned
    ? `${LOCALE_COOKIE}=${pinned}; Path=${COOKIE_PATH}; Max-Age=${LOCALE_COOKIE_MAX_AGE}; SameSite=Lax`
    : `${LOCALE_COOKIE}=; Path=${COOKIE_PATH}; Max-Age=0; SameSite=Lax`;
}

/**
 * Create a session row, enforce maxSessionsPerUser cap, sign a JWT, and return
 * the redirect response.
 *
 * Shared by login, registration and demo login (dedup: this was a byte-for-byte
 * clone in login.ts and register.ts). The JWT-misconfiguration branch uses the
 * precise `auth.jwtSecretMissing` message across all three call sites.
 * @param request
 * @param database
 * @param config
 * @param userId
 * @param role
 * @param ip
 * @param t
 * @returns the post-login response that sets the token cookie and redirects
 */
async function createSessionAndCookie(
  request: Request,
  database: Kysely<DB>,
  config: Config,
  userId: string,
  role: UserRole,
  ip: string,
  t: TranslatorFn | undefined,
): Promise<Response> {
  // Fail before any DB write: a server that cannot sign the token must not
  // insert a session row (or evict an existing one) it can never hand out.
  const jwtSecret = config.auth.jwtSecret;
  if (!jwtSecret) {
    return jsonError({
      message: t?.("auth.jwtSecretMissing",) ?? "Server misconfigured: JWT secret not set",
      status: HttpStatus.InternalServerError,
    },);
  }

  const userAgent = request.headers.get("User-Agent",);
  const sessionId = uid();
  const jwtExpiresIn = config.auth.jwtExpiresIn ?? 86_400;

  // Sign before every DB write: a signing failure must not insert a session
  // row or evict an existing one.
  const token = await signJwt({
    secret: jwtSecret,
    issuer: config.auth.jwtIssuer,
    userId,
    role,
    sessionId,
    expiresInSeconds: jwtExpiresIn,
  },);

  await database.transaction().execute(async (trx,) => {
    // Enforce maxSessionsPerUser cap: evict oldest session if at limit
    const maxSessions = config.auth.maxSessionsPerUser ?? 10;
    const existingCount = await trx
      .selectFrom("sessions",)
      .select(trx.fn.countAll().as("cnt",),)
      .where("user_id", "=", userId,)
      .executeTakeFirst();

    const cnt = Number(existingCount?.cnt ?? 0,);
    if (cnt >= maxSessions) {
      // Evict the oldest session by creation time (session ids are random UUIDs)
      await trx
        .deleteFrom("sessions",)
        .where("user_id", "=", userId,)
        .orderBy("created_at", "asc",)
        .limit(1,)
        .execute();
    }

    await trx
      .insertInto("sessions",)
      .values({
        id: sessionId,
        user_id: userId,
        secret_hash: `jwt:${sessionId}`,
        ip,
        user_agent: userAgent,
        expires_at: new Date(Date.now() + config.auth.sessionTimeoutHours * 60 * 60 * 1000,).toISOString(),
      },)
      .execute();
  },);

  // Pin or clear the UI-locale cookie from the stored preference so a new
  // browser renders the account locale on its first request after login.
  const settingsRow = await database
    .selectFrom("users",)
    .select("settings",)
    .where("id", "=", userId,)
    .executeTakeFirst();

  const storedLocale = settingsRow?.settings
    ? (jsonParseOr(settingsRow.settings, {},) as Record<string, unknown>).locale
    : undefined;

  const headers = new Headers({ "HX-Redirect": "/views/chat", },);
  headers.append("Set-Cookie", setTokenCookie(token, jwtExpiresIn,),);
  headers.append("Set-Cookie", localeCookie(storedLocale,),);

  return new Response("OK", { status: HttpStatus.OK, headers, },);
}

/**
 * @param request
 * @param database
 * @param derivedUserId
 * @param derivedSessionId
 * @returns an empty 200 that expires the token cookie
 */
async function handleLogout(
  request: Request,
  database: Kysely<DB>,
  derivedUserId: string | null = null,
  derivedSessionId: string | null = null,
): Promise<Response> {
  // SECURITY: only delete the session row when both the userId and sessionId
  // came from the authenticated middleware (signature-verified JWT + DB-bound
  // session). Previously logout parsed `sid` from an unverified JWT cookie,
  // so a forged token + known session id was a logout DoS.
  void request;
  if (derivedUserId && derivedSessionId) {
    await database
      .deleteFrom("sessions",)
      .where("id", "=", derivedSessionId,)
      .where("user_id", "=", derivedUserId,)
      .execute();
  }

  return new Response(null, {
    status: HttpStatus.OK,
    headers: {
      "Set-Cookie": `${TOKEN_COOKIE}=; Path=${COOKIE_PATH}; Max-Age=0; HttpOnly; SameSite=Lax`,
    },
  },);
}

/**
 * @param request
 * @param database
 * @param derivedUserId
 * @returns the caller's own profile, or 401 when no verified user is bound
 */
async function handleMe(
  request: Request,
  database: Kysely<DB>,
  derivedUserId: string | null = null,
): Promise<Response> {
  // SECURITY: only trust userId from the authenticated middleware path.
  // Falling back to a base64 decode of the cookie (no signature check) allowed
  // impersonation by anyone who could set a cookie with a chosen `sub`.
  // The route is mounted on authProtectedRoutes so the middleware runs first;
  // if it failed to bind a userId the response is 401, not "trust the cookie".
  void request;
  if (!derivedUserId) {
    return unauthorized();
  }

  const user = await database
    .selectFrom("users",)
    .select(["id", "username", "display_name", "role", "created_at", "last_seen_at",],)
    .where("id", "=", derivedUserId,)
    .executeTakeFirst();

  if (!user) { return notFound("User not found",); }
  return jsonResponse(user,);
}

export { createSessionAndCookie, handleLogout, handleMe, };
