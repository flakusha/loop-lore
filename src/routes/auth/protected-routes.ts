// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Protected auth routes: MFA enroll/verify, logout, me.
 * Split from index.ts to keep the size gate green; behavior unchanged.
 */
import { Elysia, t, } from "elysia";
import { listAuthFactors, } from "../../auth/factors/totp-enrollment";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { uid, } from "../../utils";
import { unauthorized, } from "../../validation/middleware";
import { ErrorResponse, VerifyFactorBody, } from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { challengeRoute, } from "./challenge-routes";
import { handleLogout, handleMe, } from "./session";
import { enrollLimiter, verifyLimiter, } from "./shared";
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
    .use(challengeRoute({ database, bridge, }, prefix,),)
    .use(totpRoute({ database, config, limiters, }, prefix,),);
}
