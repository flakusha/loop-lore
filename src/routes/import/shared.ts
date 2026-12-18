// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/routes/import/shared.ts
//
// Helpers shared by the remote character-source import routes: session auth,
// provider-error mapping, and query tag normalisation.

import type { Kysely, } from "kysely";
import { SourceBlockedError, SourceRateLimitedError, } from "../../characters/sources/rate-limiter";
import type { AuthConfig, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { authenticate, } from "../../middleware/auth";
import { HttpStatus, jsonError, } from "../http-utils";

/**
 * Authenticate like `POST /actors/import`: direct `authenticate()` call,
 * session user id required.
 * @returns the auth context, or a ready-to-return 401 Response
 */
export async function requireUser(
  ctx: { request: Request },
  database: Kysely<DB>,
  authConfig: AuthConfig,
): Promise<{ userId: string; userRole: string | null } | Response> {
  const authResult = await authenticate({ request: ctx.request, database, authConfig, },);
  if (authResult instanceof Response) { return authResult; }
  if (!authResult.context.userId) {
    return jsonError({
      message: "Missing or invalid Authorization header",
      status: HttpStatus.Unauthorized,
    },);
  }

  return { userId: authResult.context.userId, userRole: authResult.context.userRole, };
}

/** Map provider failures onto the public error surface. */
export function sourceErrorResponse(error: unknown,): Response {
  if (error instanceof SourceBlockedError) {
    return jsonError({
      message: error.message,
      status: HttpStatus.ServiceUnavailable,
      data: { code: "source_blocked", retryAfterMs: error.retryAfterMs, },
    },);
  }

  if (error instanceof SourceRateLimitedError) {
    return jsonError({
      message: error.message,
      status: HttpStatus.TooManyRequests,
      data: { code: "rate_limited", retryAfterMs: error.retryAfterMs, },
    },);
  }

  const status = typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
  if (status === 400) {
    return jsonError({
      message: error instanceof Error ? error.message : "invalid remote id",
      status: HttpStatus.BadRequest,
    },);
  }

  return jsonError({
    message: error instanceof Error ? error.message : "source request failed",
    status: HttpStatus.BadGateway,
  },);
}

/** Normalise a repeated-param or comma-separated query value to a tag list. */
export function tagList(value: string | string[] | undefined,): string[] | undefined {
  if (value === undefined) { return undefined; }
  const list = (Array.isArray(value,) ? value : value.split(",",)).map((s,) => s.trim()).filter(Boolean,);
  return list.length > 0 ? list : undefined;
}
