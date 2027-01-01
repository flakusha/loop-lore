// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 371
// Cohesive protected-auth route wiring barrel; mounting order and shared guards live in one place.

/**
 * Protected auth routes: MFA enroll/verify, logout, me.
 * Split from index.ts to keep the size gate green; behavior unchanged.
 */
import { Elysia, t, } from "elysia";
import { listAuthFactors, } from "../../auth/factors/totp-enrollment";
import { hashPassword, verifyPassword, } from "../../auth/password";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { uid, } from "../../utils";
import { unauthorized, } from "../../validation/middleware";
import { ErrorResponse, VerifyFactorBody, } from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { handleEmailChangeConfirm, handleEmailChangeRequest, } from "./account-email";
import { challengeRoute, } from "./challenge-routes";
import { handleLogout, handleMe, } from "./session";
import { emailChangeLimiter, enrollLimiter, passwordChangeLimiter, verifyLimiter, } from "./shared";
import { totpRoute, } from "./totp-routes";
import type { HandleOpts, } from "./types";
import { handleVerifyFactor, } from "./verify";

/** Deliverable MFA factor kinds accepted at enrollment. */
export type EnrollableKind = "email" | "messenger-matrix" | "messenger-im";

/** Request body for `POST /auth/factors`. */
const EnrollFactorBody = t.Object({
  kind: t.UnionEnum(["email", "messenger-matrix", "messenger-im",],),
  target: t.String({ minLength: 1, maxLength: 320, },),
},);

/**
 * Enroll a delivery factor for the authenticated caller.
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

/** Request body for `POST /auth/email/change/request`. */
const EmailChangeRequestBody = t.Object({
  newEmail: t.String({ minLength: 3, maxLength: 320, },),
},);

/** Request body for `POST /auth/email/change/confirm`. */
const EmailChangeConfirmBody = t.Object({
  token: t.String({ minLength: 64, maxLength: 64, },),
},);

/** Request body for `POST /auth/password/change`. */
const PasswordChangeBody = t.Object({
  currentPassword: t.String({ minLength: 1, maxLength: 200, },),
  newPassword: t.String({ minLength: 6, maxLength: 200, },),
},);

/**
 * Change the caller's password after verifying the current one; revokes
 * every OTHER session, keeping the current one.
 */
async function handlePasswordChange(options: {
  database: HandleOpts["database"];
  userId: string | null;
  sessionId: string | null;
  limiter: RateLimiter;
  currentPassword: string;
  newPassword: string;
},): Promise<Response> {
  const { database, userId, sessionId, limiter, currentPassword, newPassword, } = options;
  if (!userId || !sessionId) { return unauthorized(); }

  if (!limiter.consume(`password-change:${userId}`,).allowed) {
    return jsonError({
      message: "Too many attempts — try again shortly",
      status: HttpStatus.TooManyRequests,
    },);
  }

  const user = await database
    .selectFrom("users",)
    .select(["secret_hash",],)
    .where("id", "=", userId,)
    .executeTakeFirst();

  const wrongCurrent = () => jsonError({ message: "Current password is incorrect", status: HttpStatus.Unauthorized, },);

  if (!user?.secret_hash || !(await verifyPassword(currentPassword, user.secret_hash,))) {
    return wrongCurrent();
  }

  // Argon2 runs before the transaction so it never holds the SQLite write lock.
  const secretHash = await hashPassword(newPassword,);
  await database.transaction().execute(async (trx,) => {
    await trx
      .updateTable("users",)
      .set({ secret_hash: secretHash, },)
      .where("id", "=", userId,)
      .execute();

    await trx
      .deleteFrom("sessions",)
      .where("user_id", "=", userId,)
      .where("id", "!=", sessionId,)
      .execute();
  },);

  return jsonResponse({ ok: true, },);
}

/**
 * Delete one of the caller's own factors; a foreign or unknown factor is
 * a uniform 404 so ownership cannot be probed.
 */
async function handleDeleteFactor(options: {
  database: HandleOpts["database"];
  userId: string | null;
  sessionId: string | null;
  factorId: string;
},): Promise<Response> {
  const { database, userId, sessionId, factorId, } = options;
  if (!userId || !sessionId) { return unauthorized(); }

  const result = await database
    .deleteFrom("auth_factors",)
    .where("id", "=", factorId,)
    .where("user_id", "=", userId,)
    .executeTakeFirst();

  if (!result || result.numDeletedRows === BigInt(0,)) {
    return jsonError({ message: "Factor not found", status: HttpStatus.NotFound, },);
  }

  return jsonResponse({ ok: true, },);
}

/** Mount the authenticated auth endpoints. */
export function authProtectedRoutes({ database, config, bridge, limiters, }: HandleOpts, prefix = "/api",): Elysia {
  return new Elysia({ name: "auth-protected", },)
    .get(
      `${prefix}/auth/factors`,
      async ({ ...rest },) => {
        const userId = "userId" in rest && typeof rest.userId === "string" ? rest.userId : null;
        const sessionId = "sessionId" in rest && typeof rest.sessionId === "string" ? rest.sessionId : null;
        if (!userId || !sessionId) { return unauthorized(); }
        const factors = await listAuthFactors({ database, userId, },);
        return jsonResponse({ factors, },);
      },
      {
        response: {
          200: t.Object({
            factors: t.Array(t.Object({
              factorId: t.String(),
              kind: t.String(),
              target: t.Union([t.String(), t.Null(),],),
              verifiedAt: t.Union([t.Number(), t.Null(),],),
              createdAt: t.Number(),
            },),),
          },),
          401: ErrorResponse,
        },
        detail: {
          summary: "List MFA factors",
          description: "List the factors of the authenticated caller (kind + verification state, never secrets).",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/factors`,
      async ({ body, ...rest },) => {
        const userId = "userId" in rest && typeof rest.userId === "string" ? rest.userId : null;
        const sessionId = "sessionId" in rest && typeof rest.sessionId === "string" ? rest.sessionId : null;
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
          200: t.Object({ factorId: t.String(), },),
          401: ErrorResponse,
          422: ErrorResponse,
          429: ErrorResponse,
        },
        detail: {
          summary: "Enroll MFA factor",
          description: "Bind a delivery destination to the authenticated MFA factor.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/logout`,
      async ({ request, ...rest },) => {
        const userId = "userId" in rest && typeof rest.userId === "string" ? rest.userId : null;
        const sessionId = "sessionId" in rest && typeof rest.sessionId === "string" ? rest.sessionId : null;

        return handleLogout(request, database, userId, sessionId,);
      },
      {
        response: { 200: t.Any(), 401: ErrorResponse, },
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
        const userId = "userId" in rest && typeof rest.userId === "string" ? rest.userId : null;

        return handleMe(request, database, userId,);
      },
      {
        response: {
          200: t.Object({
            id: t.String(),
            username: t.String(),
            display_name: t.String(),
            role: t.String(),
            created_at: t.String(),
            last_seen_at: t.Union([t.String(), t.Null(),],),
          },),
          401: ErrorResponse,
          404: ErrorResponse,
        },
        detail: { summary: "Current user", description: "Get the authenticated profile.", tags: ["Auth",], },
      },
    )
    .post(
      `${prefix}/auth/factors/verify`,
      async ({ request, body, ...rest },) => {
        const userId = "userId" in rest && typeof rest.userId === "string" ? rest.userId : null;
        const sessionId = "sessionId" in rest && typeof rest.sessionId === "string" ? rest.sessionId : null;
        const userRole = "userRole" in rest && typeof rest.userRole === "string" ? rest.userRole : null;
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
          200: t.Any(),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          410: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Verify MFA factor",
          description: "Consume an MFA challenge and elevate the session with amr + auth_time claims.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/password/change`,
      async ({ body, ...rest },) => {
        const userId = "userId" in rest && typeof rest.userId === "string" ? rest.userId : null;
        const sessionId = "sessionId" in rest && typeof rest.sessionId === "string" ? rest.sessionId : null;
        const { currentPassword, newPassword, } = body as { currentPassword: string; newPassword: string };

        return handlePasswordChange({
          database,
          userId,
          sessionId,
          limiter: limiters?.passwordChangeLimiter ?? passwordChangeLimiter,
          currentPassword,
          newPassword,
        },);
      },
      {
        body: PasswordChangeBody,
        response: {
          200: t.Object({ ok: t.Boolean(), },),
          401: ErrorResponse,
          422: ErrorResponse,
          429: ErrorResponse,
        },
        detail: {
          summary: "Change password",
          description: "Verify the current password, replace it, and revoke every other session.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/email/change/request`,
      async ({ body, ...rest },) => {
        const userId = "userId" in rest && typeof rest.userId === "string" ? rest.userId : null;
        const sessionId = "sessionId" in rest && typeof rest.sessionId === "string" ? rest.sessionId : null;
        if (!userId || !sessionId) { return unauthorized(); }

        return handleEmailChangeRequest({
          database,
          bridge,
          userId,
          newEmail: (body as { newEmail: string }).newEmail,
          limiter: limiters?.emailChangeLimiter ?? emailChangeLimiter,
        },);
      },
      {
        body: EmailChangeRequestBody,
        response: {
          200: t.Object({ ok: t.Boolean(), },),
          400: ErrorResponse,
          401: ErrorResponse,
          409: ErrorResponse,
          422: ErrorResponse,
          429: ErrorResponse,
          503: ErrorResponse,
        },
        detail: {
          summary: "Request email change",
          description:
            "Deliver a confirmation code to the new recovery address; the current email stays in place until confirmed.",
          tags: ["Auth",],
        },
      },
    )
    .post(
      `${prefix}/auth/email/change/confirm`,
      async ({ body, ...rest },) => {
        const userId = "userId" in rest && typeof rest.userId === "string" ? rest.userId : null;
        const sessionId = "sessionId" in rest && typeof rest.sessionId === "string" ? rest.sessionId : null;
        if (!userId || !sessionId) { return unauthorized(); }

        return handleEmailChangeConfirm({
          database,
          userId,
          token: (body as { token: string }).token,
          limiter: limiters?.emailChangeLimiter ?? emailChangeLimiter,
        },);
      },
      {
        body: EmailChangeConfirmBody,
        response: {
          200: t.Object({ ok: t.Boolean(), },),
          400: ErrorResponse,
          401: ErrorResponse,
          409: ErrorResponse,
          422: ErrorResponse,
          429: ErrorResponse,
        },
        detail: {
          summary: "Confirm email change",
          description: "Consume the code sent to the new address, swap the recovery email and mark it verified.",
          tags: ["Auth",],
        },
      },
    )
    .delete(
      `${prefix}/auth/factors/:factorId`,
      async ({ params, ...rest },) => {
        const userId = "userId" in rest && typeof rest.userId === "string" ? rest.userId : null;
        const sessionId = "sessionId" in rest && typeof rest.sessionId === "string" ? rest.sessionId : null;

        return handleDeleteFactor({ database, userId, sessionId, factorId: params.factorId, },);
      },
      {
        response: {
          200: t.Object({ ok: t.Boolean(), },),
          401: ErrorResponse,
          404: ErrorResponse,
        },
        detail: {
          summary: "Delete MFA factor",
          description: "Delete one of the caller's own factors; a foreign or unknown factor answers 404.",
          tags: ["Auth",],
        },
      },
    )
    .use(challengeRoute({ database, bridge, }, prefix,),)
    .use(totpRoute({ database, config, limiters, }, prefix,),);
}
