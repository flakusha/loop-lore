// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Elysia validation & error middleware.
 …
 18:
 */

import { SmkMissingError, } from "../crypto/smk";
import { getLogger, } from "../logger";
import {
  API_VERSION,
  BadRequestError,
  ErrorCode,
  ForbiddenError,
  NotFoundError,
  StaleChatKeyError,
} from "../routes/http-utils";

/**
 * Elysia `onError` handler that standardises validation and service-layer error responses.
 *
 * Register on the root app:
 *   app.onError(({ code, error, set }) => onValidationError(code, error, set))
 *
 * Cannot be used via `.use()` — Elysia scopes onError per-plugin instance
 * and validation errors from child routes don't bubble up to parent plugins.
 * @param code - Elysia error code (number or `"VALIDATION"` / `"NOT_FOUND"` / `"PARSE"` / `"INTERNAL_SERVER_ERROR"` / `"INVALID_COOKIE_SIGNATURE"` / `"INVALID_FILE_TYPE"` / `"UNKNOWN"`)
 * @param error - error thrown by the route handler
 * @param set - Elysia `set` context (status is mutated in place)
 * @param set.status - HTTP status to set (mutated by this function)
 * @returns error payload `{ error, code, details? }` (or `{ error: "Internal server error", code: "SERVER_ERROR" }` on logger failure / unhandled errors).
 */
export function onValidationError(
  code:
    | number
    | "VALIDATION"
    | "NOT_FOUND"
    | "PARSE"
    | "INTERNAL_SERVER_ERROR"
    | "INVALID_COOKIE_SIGNATURE"
    | "INVALID_FILE_TYPE"
    | "UNKNOWN",
  error: Error,
  set: { status?: number },
): Record<string, unknown> {
  const err = error as any;

  // ── Elysia validation error (schema mismatch) ───────────
  if (code === "VALIDATION") {
    set.status = 422;

    const details: { field: string; message: string }[] = [];

    try {
      const errors = err.validator.Errors(err.value,);
      for (const e of errors) {
        const field = (e.path ?? "").replace(/^\//, "",);
        if (field && e.message) {
          details.push({ field, message: e.message, },);
        }
      }
    } catch {
      if (err.valueError?.path && err.valueError?.message) {
        details.push({
          field: (err.valueError.path as string).replace(/^\//, "",),
          message: err.valueError.message as string,
        },);
      } else {
        details.push({ field: "body", message: err.message ?? "Validation failed", },);
      }
    }

    return {
      error: "Validation failed",
      code: "VALIDATION_ERROR",
      details: details.length > 0 ? details : [{ field: "body", message: err.message ?? "Validation failed", },],
      meta: { api_version: API_VERSION, },
    };
  }

  // ── Elysia "NOT_FOUND" for unmatched routes ─────────────
  if (code === "NOT_FOUND") {
    set.status = 404;
    return { error: err.message ?? "Not found", code: "NOT_FOUND", meta: { api_version: API_VERSION, }, };
  }

  // ── Elysia "PARSE" — body parse failure (e.g. multipart with no schema) ──
  if (code === "PARSE") {
    set.status = 400;
    try {
      getLogger().error(
        "Failed to parse request body",
        error instanceof Error ? error : new Error(String(error,),),
      );
    } catch {
      // Logger not initialized — never let logging break the error response.
    }

    return {
      error: "Failed to parse request body",
      code: ErrorCode.ParseError,
      meta: { api_version: API_VERSION, },
    };
  }

  // ── Tampered/stale signed cookie: client error, not a server fault ──
  if (code === "INVALID_COOKIE_SIGNATURE") {
    set.status = 401;
    return { error: "Invalid cookie signature", code: "UNAUTHORIZED", meta: { api_version: API_VERSION, }, };
  }

  // ── Unsupported uploaded file type: client error, not a server fault ──
  if (code === "INVALID_FILE_TYPE") {
    set.status = 400;
    return {
      error: err?.message ?? "Invalid file type",
      code: ErrorCode.BadRequest,
      meta: { api_version: API_VERSION, },
    };
  }

  // ── Service-layer errors ────────────────────────────────
  if (err instanceof NotFoundError) {
    set.status = 404;
    return { error: err.message, code: "NOT_FOUND", meta: { api_version: API_VERSION, }, };
  }

  if (err instanceof ForbiddenError) {
    set.status = 403;
    return { error: err.message, code: "FORBIDDEN", meta: { api_version: API_VERSION, }, };
  }

  if (err instanceof BadRequestError) {
    set.status = 400;
    return { error: err.message, code: ErrorCode.BadRequest, meta: { api_version: API_VERSION, }, };
  }

  // A client-supplied encrypted payload named a key that is not live for this
  // chat (the chat key was rotated when a participant left). Recoverable: the
  // client refetches the key, re-encrypts the plaintext and retries once.
  if (err instanceof StaleChatKeyError) {
    set.status = 400;
    return { error: err.message, code: ErrorCode.StaleChatKey, meta: { api_version: API_VERSION, }, };
  }

  // The server master key is not loaded and the write needs it: refused, never
  // downgraded to plaintext. The message names the key to set, nothing internal.
  if (err instanceof SmkMissingError) {
    set.status = 503;
    return { error: err.message, code: ErrorCode.ServiceUnavailable, meta: { api_version: API_VERSION, }, };
  }

  // ── Unknown errors → 500 ────────────────────────────────
  // Never leak `err.message` to the client: SQL errors, file paths, and
  // stack frames can disclose schema, infrastructure topology, or secrets.
  // Log the full error server-side and return a generic envelope.
  try {
    getLogger().error(
      "Unhandled error in Elysia onError handler",
      error instanceof Error ? error : new Error(String(error,),),
      { code, },
    );
  } catch {
    // Logger not initialized — silently swallow; never let logging break
    // the error response.
  }

  set.status = 500;
  return { error: "Internal server error", code: "SERVER_ERROR", meta: { api_version: API_VERSION, }, };
}

/**
 * Helper to create a 401 response for guard handlers.
 * @param message - error message returned in the body
 * @returns 401 `Response` with `{ error, code: "UNAUTHORIZED" }` JSON body.
 */
export function unauthorized(message = "Unauthorized",): Response {
  return Response.json({ error: message, code: "UNAUTHORIZED", meta: { api_version: API_VERSION, }, }, {
    status: 401,
  },);
}

/**
 * Helper to create a 403 response for guard handlers.
 * @param message - error message returned in the body
 * @returns 403 `Response` with `{ error, code: "FORBIDDEN" }` JSON body.
 */
export function forbidden(message = "Forbidden",): Response {
  return Response.json({ error: message, code: "FORBIDDEN", meta: { api_version: API_VERSION, }, }, { status: 403, },);
}

/**
 * Helper to create a 404 response for guard handlers.
 * @param message - error message returned in the body
 * @returns 404 `Response` with `{ error, code: "NOT_FOUND" }` JSON body.
 */
export function notFound(message = "Not found",): Response {
  return Response.json({ error: message, code: "NOT_FOUND", meta: { api_version: API_VERSION, }, }, { status: 404, },);
}
