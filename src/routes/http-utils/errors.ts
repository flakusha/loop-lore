// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { TranslatorFn, } from "../../i18n/types";
import type { Logger, } from "../../logger";
import { type AuthFields, requestAuth, } from "./handler-context";
import { ErrorCode, type ErrorCodeLike, HttpStatus, type HttpStatusCode, } from "./status";
import type { ApiResponseMeta, JsonErrorOptions, } from "./types";

/**
 * Current API version injected into every response envelope.
 * Bump when introducing breaking changes and mounting a new `/api/vN/` surface.
 */
export const API_VERSION = "1" as const;

/** Shared meta block for all API responses. */
export const API_META: ApiResponseMeta = { api_version: API_VERSION, };

/**
 * @param error - caught value
 * @returns its message for Error instances, String() otherwise
 */
export function errorMessage(error: unknown,): string {
  return error instanceof Error ? error.message : String(error,);
}

const STATUS_TO_CODE: Record<number, ErrorCode> = {
  [HttpStatus.BadRequest]: ErrorCode.BadRequest,
  [HttpStatus.Unauthorized]: ErrorCode.Unauthorized,
  [HttpStatus.Forbidden]: ErrorCode.Forbidden,
  [HttpStatus.NotFound]: ErrorCode.NotFound,
  [HttpStatus.Conflict]: ErrorCode.Conflict,
  [HttpStatus.Gone]: ErrorCode.Gone,
  [HttpStatus.UnprocessableEntity]: ErrorCode.ValidationError,
  [HttpStatus.TooManyRequests]: ErrorCode.TooManyRequests,
  [HttpStatus.InternalServerError]: ErrorCode.ServerError,
  [HttpStatus.NotImplemented]: ErrorCode.NotImplemented,
  [HttpStatus.BadGateway]: ErrorCode.BadGateway,
  [HttpStatus.ServiceUnavailable]: ErrorCode.ServiceUnavailable,
  [HttpStatus.GatewayTimeout]: ErrorCode.GatewayTimeout,
  [HttpStatus.InsufficientStorage]: ErrorCode.InsufficientStorage,
};

export function jsonError(message: string, status?: HttpStatusCode, code?: ErrorCodeLike,): Response;
export function jsonError(options: JsonErrorOptions,): Response;
/**
 * Positional form is legacy; when `t` is set the message is an i18n key.
 * @param messageOrOptions
 * @param status
 * @param code
 * @returns a JSON error envelope carrying `message`, `status`, `code` and the shared `meta`
 */
export function jsonError(
  messageOrOptions: string | JsonErrorOptions,
  status: HttpStatusCode = HttpStatus.BadRequest,
  code?: ErrorCodeLike,
): Response {
  const opts = typeof messageOrOptions === "string"
    ? { message: messageOrOptions, status, code, }
    : messageOrOptions;

  const message = opts.t ? opts.t(opts.message,) : opts.message;
  const resolvedStatus = opts.status ?? (typeof messageOrOptions === "string" ? status : HttpStatus.BadRequest);
  const resolvedCode = opts.code ?? STATUS_TO_CODE[resolvedStatus] ?? ErrorCode.ServerError;
  // `data` is spread rather than always present so an unset payload leaves the
  // serialized body byte-identical to before.
  const body = { error: message, code: resolvedCode, meta: API_META, ...(opts.data ? { data: opts.data, } : {}), };
  return Response.json(body, { status: resolvedStatus, },);
}

/**
 * 404 Not Found with NOT_FOUND code.
 * @param message
 * @param t
 * @returns a 404 JSON error carrying the NOT_FOUND code
 */
export function notFoundResponse(message?: string, t?: TranslatorFn,): Response {
  const msg = message ?? t?.("errors.notFound",) ?? "Not found";
  return jsonError({ message: msg, status: HttpStatus.NotFound, code: ErrorCode.NotFound, },);
}

/**
 * 404 for an emotion-avatar job the caller may not see.
 *
 * Shared so the "unknown job" and "job owned by someone else" replies are
 * byte-identical across surfaces — a differing body would let a caller probe
 * for job existence. Only the response shape is shared: each call site keeps
 * its own ownership decision (see `job.userId` vs `job.actorId`).
 * @param t
 * @returns the same 404 body for an unknown and a not-owned job, so job existence cannot be probed
 */
export function emotionJobNotFoundResponse(t?: TranslatorFn,): Response {
  return jsonError({
    message: t?.("characters.emotionJobNotFound",) ?? "Job not found",
    status: HttpStatus.NotFound,
  },);
}

/**
 * 404 "Not found or not owner" — ownership check failure.
 * @param entity
 * @param t
 * @returns a 404 naming `entity` as "not found or not owner", hiding which check failed
 */
export function notOwnerResponse(entity = "Resource", t?: TranslatorFn,): Response {
  return notFoundResponse(`${entity} ${t?.("errors.notFound",) ?? "not found or not owner"}`, t,);
}

/**
 * 401 Unauthorized.
 * @param message
 * @param t
 * @returns a 401 JSON error body
 */
export function unauthorizedResponse(message?: string, t?: TranslatorFn,): Response {
  const msg = message ?? t?.("errors.unauthorized",) ?? "Unauthorized";
  return jsonError({ message: msg, status: HttpStatus.Unauthorized, code: ErrorCode.Unauthorized, },);
}

/**
 * 403 Forbidden.
 * @param message
 * @param t
 * @returns a 403 JSON error body
 */
export function forbiddenResponse(message?: string, t?: TranslatorFn,): Response {
  const msg = message ?? t?.("errors.forbidden",) ?? "Forbidden";
  return jsonError({ message: msg, status: HttpStatus.Forbidden, code: ErrorCode.Forbidden, },);
}

/**
 * 400 Bad Request with message.
 * @param message
 * @returns a 400 JSON error body carrying `message`
 */
export function badRequestResponse(message: string,): Response {
  return jsonError({ message, status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
}

/**
 * 409 Conflict — well-formed request that resolves to no single target
 * (ambiguous identifier, optimistic-lock mismatch).
 * @param message
 * @param data Machine-readable payload for clients that must act on the
 * conflict. Omitted from the body when unset.
 * @returns {Response}
 */
export function conflictResponse(message: string, data?: Record<string, unknown>,): Response {
  return jsonError({ message, status: HttpStatus.Conflict, code: ErrorCode.Conflict, ...(data ? { data, } : {}), },);
}

/**
 * 500 Internal Server Error — a server-side invariant the caller cannot fix.
 * @param message
 * @param data
 * @returns {Response}
 */
export function internalErrorResponse(message: string, data?: Record<string, unknown>,): Response {
  return jsonError({
    message,
    status: HttpStatus.InternalServerError,
    code: ErrorCode.ServerError,
    ...(data ? { data, } : {}),
  },);
}

/**
 * Log an unexpected failure and answer a generic 500.
 *
 * Folds the `log().error(operation, …) + return jsonError("Internal
 * server error", 500,)` pair repeated across route catch blocks. The
 * caller passes its own module-scoped logger so the record keeps its
 * namespace; the wire body is byte-identical to the inlined pair.
 * @param logger - the caller's module-scoped logger
 * @param operation - what failed (log only, never sent on the wire)
 * @param error - the caught value
 * @returns {Response}
 */
export function internalError(logger: Logger, operation: string, error: unknown,): Response {
  logger.error(operation, error instanceof Error ? error : undefined,);
  return internalErrorResponse("Internal server error",);
}

/**
 * Extract userId from Elysia context, or a localized 401 Response.
 * @param ctx
 * @returns the caller's userId, or a 401 Response when the context carries none
 */
export function requireUserId(ctx: unknown,): string | Response {
  const { userId, t, } = requestAuth(ctx,);
  if (!userId) {
    return unauthorizedResponse(t?.("errors.unauthorized",) ?? "Unauthorized",);
  }

  return userId;
}

/** Auth fields {@link requireAuth} hands back once a userId is present. */
export interface RequiredAuth {
  userId: string;
  userRole: AuthFields["userRole"];
  t: AuthFields["t"];
}

/**
 * Single-parse variant of {@link requireUserId}: reads the derive's auth
 * fields once and hands back identity, role and translator together, or the
 * same localized 401 Response `requireUserId` builds.
 * @param ctx
 * @returns auth fields with a non-null userId, or a 401 Response
 */
export function requireAuth(ctx: unknown,): RequiredAuth | Response {
  const { userId, userRole, t, } = requestAuth(ctx,);
  if (typeof userId !== "string") {
    return unauthorizedResponse(t?.("errors.unauthorized",) ?? "Unauthorized",);
  }

  return { userId, userRole, t, };
}
