// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { TranslatorFn, } from "../../i18n/types";
import { requestAuth, } from "./handler-context";

// ── Auth helpers ──────────────────────────────────────────────

/**
 * Extract auth fields (userId, userRole) from Elysia context.
 * @param ctx
 * @returns {{ userId: string | null; userRole: string | null; }}
 */
export function extractAuth(ctx: unknown,): { userId: string | null; userRole: string | null } {
  const { userId, userRole, } = requestAuth(ctx,);
  return { userId, userRole, };
}

// ── HTTP status code constants ────────────────────────────────

export const HttpStatus = {
  OK: 200,
  Created: 201,
  Accepted: 202,
  NoContent: 204,
  BadRequest: 400,
  Unauthorized: 401,
  Forbidden: 403,
  NotFound: 404,
  Conflict: 409,
  Gone: 410,
  TooManyRequests: 429,
  UnprocessableEntity: 422,
  InternalServerError: 500,
  NotImplemented: 501,
  BadGateway: 502,
  ServiceUnavailable: 503,
  GatewayTimeout: 504,
  InsufficientStorage: 507,
} as const;

/** */
export type HttpStatusCode = (typeof HttpStatus)[keyof typeof HttpStatus];

export const ErrorCode = {
  BadRequest: "BAD_REQUEST",
  Unauthorized: "UNAUTHORIZED",
  Forbidden: "FORBIDDEN",
  NotFound: "NOT_FOUND",
  PermissionRefused: "PERMISSION_REFUSED",
  ValidationError: "VALIDATION_ERROR",
  StaleChatKey: "STALE_CHAT_KEY",
  TooManyRequests: "TOO_MANY_REQUESTS",
  ServerError: "SERVER_ERROR",
  Conflict: "CONFLICT",
  NotImplemented: "NOT_IMPLEMENTED",
  ServiceUnavailable: "SERVICE_UNAVAILABLE",
  ParseError: "PARSE_ERROR",
  Gone: "GONE",
  BadGateway: "BAD_GATEWAY",
  GatewayTimeout: "GATEWAY_TIMEOUT",
  InsufficientStorage: "INSUFFICIENT_STORAGE",
  QuotaExceeded: "federation.quota_exceeded",
  StorageUnavailable: "federation.storage_unavailable",
} as const;
/** */
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/**
 * An error code as accepted at the call site: the documented {@link ErrorCode}
 * vocabulary, or any runtime string forwarded verbatim from a service-layer
 * result. `(string & {})` keeps autocomplete on the known literals while
 * admitting arbitrary strings, so callers never need `as never`.
 *
 * Runtime behavior is unchanged: the string is serialized into the error body
 * as-is (exactly what `code as never` did before this type existed).
 */
export type ErrorCodeLike = ErrorCode | (string & {});
/** */
export class NotFoundError extends Error {
  /**
   * @param entity
   * @param id
   * @param options
   */
  constructor(entity: string, id: string, options?: ErrorOptions,) {
    super(`${entity} not found: ${id}`, options,);
    this.name = "NotFoundError";
  }
}

/** */
export class ForbiddenError extends Error {
  /**
   * @param msg
   * @param options
   */
  constructor(msg = "Forbidden", options?: ErrorOptions,) {
    super(msg, options,);
    this.name = "ForbiddenError";
  }
}

/** */
export class BadRequestError extends Error {
  /**
   * @param msg
   * @param options
   */
  constructor(msg = "Bad request", options?: ErrorOptions,) {
    super(msg, options,);
    this.name = "BadRequestError";
  }
}

/**
 * A client-supplied encrypted payload named a key that is not live for this
 * chat — the chat key was rotated when a participant left. RECOVERABLE: the
 * client refetches the key, re-encrypts the plaintext and retries.
 */
export class StaleChatKeyError extends Error {
  /**
   * @param msg
   * @param options
   */
  constructor(msg = "Stale chat key", options?: ErrorOptions,) {
    super(msg, options,);
    this.name = "StaleChatKeyError";
  }
}

/**
 * Create a translated error message.
 * If `t` is provided, translates the key; otherwise returns the key as-is.
 * @param key
 * @param t
 * @returns {string}
 */
export function translateError(key: string, t?: TranslatorFn,): string {
  return t ? t(key,) : key;
}
