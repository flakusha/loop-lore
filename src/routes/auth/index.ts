// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 285

/**
 * Auth Routes
 *
 *   POST /api/auth/login      — authenticate, create session, return JWT
 *   POST /api/demo-login      — solo/demo mode login (no password)
 *   POST /api/auth/register   — create account + auto-login
 *   POST /api/auth/logout     — revoke session, clear cookie
 *   GET  /api/auth/me         — current user profile
 *
 * Login form submits form-encoded. On success: HX-Redirect + Set-Cookie.
 * On failure: error HTML for htmx error swap.
 */

import { Elysia, t, } from "elysia";
import type { TranslatorFn, } from "../../i18n/types";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { uid, } from "../../utils";
import { unauthorized, } from "../../validation/middleware";
import { ErrorResponse, SuccessResponse, VerifyFactorBody, } from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { handleAccountCodeRequest, handlePasswordReset, handleVerifyEmail, } from "./account-email";
import { AccountTokenPurpose, } from "./account-tokens";
import { challengeRoute, } from "./challenge-routes";
import { handleDemoLogin, handleLogin, } from "./login";
import { handleRegister, } from "./register";
import { handleLogout, handleMe, } from "./session";
import { accountMailLimiter, accountTokenLimiter, enrollLimiter, getClientIp, verifyLimiter, } from "./shared";
import type { HandleOpts, } from "./types";
import { handleVerifyFactor, } from "./verify";

export {
  createAccountMailLimiter,
  createAccountTokenLimiter,
  createDemoLoginLimiter,
  createEnrollLimiter,
  createLoginLimiter,
  createRegisterLimiter,
  createVerifyLimiter,
  resetDemoLoginRateLimiter,
  resetEnrollRateLimiter,
  resetLoginRateLimiter,
  resetRegisterRateLimiter,
  resetVerifyRateLimiter,
} from "./shared";

/** Deliverable MFA factor kinds accepted at enrollment. */
type EnrollableKind = "email" | "messenger-matrix" | "messenger-im";

/** Request body for `POST /auth/factors`. */
const EnrollFactorBody = t.Object({
  kind: t.UnionEnum(["email", "messenger-matrix", "messenger-im",],),
  target: t.String({ minLength: 1, maxLength: 320, },),
},);

/** Request body for the public account-code endpoints. */
const AccountEmailBody = t.Object({ email: t.String({ minLength: 3, maxLength: 320, },), },);
/** Request body for consuming an account verification code. */
const AccountTokenBody = t.Object({ token: t.String({ minLength: 64, maxLength: 64, },), },);
/** Request body for a self-service password reset. */
const PasswordResetBody = t.Object({
  token: t.String({ minLength: 64, maxLength: 64, },),
  password: t.String({ minLength: 6, maxLength: 200, },),
},);

/** Pull the optional i18n translator supplied by the host app's derive hook. */
function translatorFrom(context: object,): TranslatorFn | undefined {
  return "t" in context && typeof context.t === "function"
    ? context.t as TranslatorFn
    : undefined;
}

/**
 * Enroll a delivery factor for the authenticated caller.
 * @param options Database, derived identity, limiter and enrollment payload.
 * @returns The new factor id, or 401/429.
 * @throws {Error} When the database insert fails.
 */
async function handleEnrollFactor(options: {
  database: HandleOpts["database"];
  userId: string | null;
  sessionId: string | null;
  limiter: RateLimiter;
  kind: EnrollableKind;
  target: string;
},): Promise<Response> {
  const { database, userId, sessionId, limiter, kind, target, } = options;
  if (!userId || !sessionId) { return unauthorized(); }

  if (!limiter.consume(`mfa-enroll:${userId}`,).allowed) {
    return jsonError({
      message: "Too many enrollment attempts — try again shortly",
      status: HttpStatus.TooManyRequests,
    },);
  }

  const id = uid();
  await database.insertInto("auth_factors",).values({
    id,
    user_id: userId,
    kind,
    target: target.trim(),
    created_at: Date.now(),
    verified_at: null,
  },).execute();

  return jsonResponse({ factorId: id, },);
}

// ── Public routes: auth runs but won't block ─────────────────

/**
 * @param root0
 * @param root0.database
 * @param root0.config
 * @param root0.limiters
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function authPublicRoutes({ database, config, bridge, limiters, }: HandleOpts, prefix = "/api",): Elysia {
  return new Elysia({ name: "auth-public", },)
    .post(
      `${prefix}/auth/login`,
      async ({ request, server, ...rest },) =>
        handleLogin(
          request,
          database,
          config,
          (rest as any).t as TranslatorFn | undefined,
          server?.requestIP(request,)?.address ?? null,
          limiters?.loginLimiter,
        ),
      {
        // Form-encoded POST; Request-first handlers trigger sucrose
        // JSON-body inference which rejects form submissions (415/400).
        // Disable body parsing — handler uses parseCredentials(request).
        parse: "none",
        response: {
          200: SuccessResponse,
        },
        detail: {
          summary: "Login",
          description: "Authenticate with username/password, create session, return JWT in cookie.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/demo-login`,
      async ({ request, server, ...rest },) =>
        handleDemoLogin(
          request,
          database,
          config,
          (rest as any).t as TranslatorFn | undefined,
          server?.requestIP(request,)?.address ?? null,
          limiters?.demoLoginLimiter,
        ),
      {
        parse: "none",
        response: {
          200: SuccessResponse,
        },
        detail: {
          summary: "Demo login",
          description: "Solo/demo mode login — no password required. Creates or reuses the demo user.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/register`,
      async ({ request, server, ...rest },) =>
        handleRegister(
          request,
          database,
          config,
          (rest as any).t as TranslatorFn | undefined,
          server?.requestIP(request,)?.address ?? null,
          limiters?.registerLimiter,
          bridge,
        ),
      {
        parse: "none",
        response: {
          200: SuccessResponse,
        },
        detail: {
          summary: "Register",
          description: "Create a new account and automatically log in. Rate-limited to 3 attempts per hour.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/email/verify/request`,
      async ({ request, body, server, ...rest },) =>
        handleAccountCodeRequest({
          request,
          database,
          bridge,
          email: body.email,
          ip: getClientIp(request, config, server?.requestIP(request,)?.address ?? null,),
          limiter: limiters?.accountMailLimiter ?? accountMailLimiter,
          purpose: AccountTokenPurpose.VerifyEmail,
          t: translatorFrom(rest,),
        },),
      {
        body: AccountEmailBody,
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          429: ErrorResponse,
          503: ErrorResponse,
        },
        detail: {
          summary: "Request email verification code",
          description: "Deliver a verification code if the address belongs to an account; always answers 200.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/email/verify`,
      async ({ request, body, server, ...rest },) =>
        handleVerifyEmail({
          request,
          database,
          token: body.token,
          ip: getClientIp(request, config, server?.requestIP(request,)?.address ?? null,),
          limiter: limiters?.accountTokenLimiter ?? accountTokenLimiter,
          t: translatorFrom(rest,),
        },),
      {
        body: AccountTokenBody,
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          429: ErrorResponse,
        },
        detail: {
          summary: "Verify account email",
          description: "Consume a verification code and mark the account email verified.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/password/forgot`,
      async ({ request, body, server, ...rest },) =>
        handleAccountCodeRequest({
          request,
          database,
          bridge,
          email: body.email,
          ip: getClientIp(request, config, server?.requestIP(request,)?.address ?? null,),
          limiter: limiters?.accountMailLimiter ?? accountMailLimiter,
          purpose: AccountTokenPurpose.ResetPassword,
          t: translatorFrom(rest,),
        },),
      {
        body: AccountEmailBody,
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          429: ErrorResponse,
          503: ErrorResponse,
        },
        detail: {
          summary: "Request password reset",
          description: "Deliver a reset code if the address belongs to an account; always answers 200.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/password/reset`,
      async ({ request, body, server, ...rest },) =>
        handlePasswordReset({
          request,
          database,
          token: body.token,
          password: body.password,
          ip: getClientIp(request, config, server?.requestIP(request,)?.address ?? null,),
          limiter: limiters?.accountTokenLimiter ?? accountTokenLimiter,
          t: translatorFrom(rest,),
        },),
      {
        body: PasswordResetBody,
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          429: ErrorResponse,
        },
        detail: {
          summary: "Reset password",
          description: "Consume a reset code, replace the password and revoke existing sessions.",
          tags: ["Auth",],
        },
      },
    );
}

// ── Protected routes: require auth ───────────────────────────

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function authProtectedRoutes({ database, config, bridge, limiters, }: HandleOpts, prefix = "/api",): Elysia {
  return new Elysia({ name: "auth-protected", },)
    .post(
      `${prefix}/auth/factors`,
      async ({ body, ...rest },) => {
        const userId = "userId" in rest && typeof rest.userId === "string"
          ? rest.userId
          : null;

        const sessionId = "sessionId" in rest && typeof rest.sessionId === "string"
          ? rest.sessionId
          : null;

        const { kind, target, } = body as { kind: EnrollableKind; target: string };

        return handleEnrollFactor({
          database,
          userId,
          sessionId,
          limiter: limiters?.enrollLimiter ?? enrollLimiter,
          kind,
          target,
        },);
      },
      {
        body: EnrollFactorBody,
        response: {
          200: SuccessResponse,
          401: ErrorResponse,
          429: ErrorResponse,
        },
        detail: {
          summary: "Enroll MFA factor",
          description: "Bind a delivery destination to the authenticated user's MFA factor.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/logout`,
      async ({ request, ...rest },) => {
        const userId = "userId" in rest && typeof rest.userId === "string"
          ? rest.userId
          : null;

        const sessionId = "sessionId" in rest && typeof rest.sessionId === "string"
          ? rest.sessionId
          : null;

        return handleLogout(request, database, userId, sessionId,);
      },
      {
        response: {
          200: SuccessResponse,
          401: ErrorResponse,
        },
        detail: {
          summary: "Logout",
          description: "Revoke current session and clear authentication cookie.",
          tags: ["Auth",],
        },
      },
    )
    .get(
      `${prefix}/auth/me`,
      async ({ request, ...rest },) => {
        const userId = "userId" in rest && typeof rest.userId === "string"
          ? rest.userId
          : null;

        return handleMe(request, database, userId,);
      },
      {
        response: {
          200: SuccessResponse,
          401: ErrorResponse,
        },
        detail: {
          summary: "Current user",
          description: "Get the authenticated user's profile.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/factors/verify`,
      async ({ request, body, ...rest },) => {
        const userId = "userId" in rest && typeof rest.userId === "string"
          ? rest.userId
          : null;

        const sessionId = "sessionId" in rest && typeof rest.sessionId === "string"
          ? rest.sessionId
          : null;

        const userRole = "userRole" in rest && typeof rest.userRole === "string"
          ? rest.userRole
          : null;

        const { challengeId, code, purpose, } = body as {
          challengeId: string;
          code: string;
          purpose:
            (typeof import("../../db/enums").ChallengePurpose)[keyof typeof import("../../db/enums").ChallengePurpose];
        };

        return handleVerifyFactor({
          database,
          config,
          userId,
          sessionId,
          userRole,
          challengeId,
          code,
          purpose,
          limiter: limiters?.verifyLimiter ?? verifyLimiter,
        },);
      },
      {
        body: VerifyFactorBody,
        response: {
          200: SuccessResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          410: ErrorResponse,
        },
        detail: {
          summary: "Verify MFA factor",
          description: "Consume an MFA challenge and elevate the session with amr + auth_time claims.",
          tags: ["Auth",],
        },
      },
    )
    .use(challengeRoute({ database, bridge, }, prefix,),);
}
