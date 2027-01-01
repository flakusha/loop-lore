// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared input validation for the plugin tree.
 *
 * Plugin routes are raw `Request` handlers, so nothing validates their bodies
 * for them. Each plugin therefore owns a per-resource schema module (one DTO
 * per endpoint) that parses through these helpers: the body shape, the ranges
 * and the allowed values are checked once, at the boundary, before any side
 * effect — instead of a check per handler that drifts from its twin.
 */

import type { Static, TSchema, } from "@sinclair/typebox";
import { Value, } from "@sinclair/typebox/value";
import { safeJsonParse, } from "../../src/utils/safe-json";

/** Default cap on a plugin JSON body (1 MiB); a route may pass a smaller one. */
const MAX_JSON_BODY_BYTES = 1024 * 1024;

/** Inclusive bounds of the `handSize` field shared by the card-game schemas. */
export const HAND_SIZE_RANGE = { minimum: 3, maximum: 7, } as const;

/** A validated payload, or the reason the payload was rejected. */
export type ParseResult<T,> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Check a payload against a resource schema.
 *
 * @param schema - the resource schema
 * @param payload - the untrusted value
 * @param messages - per-field message overrides, keyed by field name
 * @returns The typed value, or the first error as a readable message.
 */
export function parseSchema<T extends TSchema,>(
  schema: T,
  payload: unknown,
  messages: Record<string, string> = {},
): ParseResult<Static<T>> {
  if (Value.Check(schema, payload,)) {
    return { ok: true, value: payload as Static<T>, };
  }

  const errors = [...Value.Errors(schema, payload,),];
  for (const error of errors) {
    const field = error.path.replace(/^\//, "",);
    if (field && messages[field]) {
      return { ok: false, error: messages[field], };
    }
  }

  const first = errors[0];
  if (!first) {
    return { ok: false, error: "invalid request body", };
  }

  const field = first.path.replace(/^\//, "",);
  return { ok: false, error: `${field || "body"}: ${first.message}`, };
}

/**
 * Read a JSON body off a request.
 *
 * An empty body is not an error (the endpoints that take no required field
 * treat it as "no fields"), but a body that is not JSON is.
 *
 * @param request - the incoming request
 * @returns The parsed body (undefined for an empty body), or an error message.
 */
export async function readJsonBody(
  request: Request,
  maxBytes: number = MAX_JSON_BODY_BYTES,
): Promise<ParseResult<unknown>> {
  const declared = Number(request.headers.get("content-length",) ?? "",);
  if (Number.isFinite(declared,) && declared > maxBytes) {
    return { ok: false, error: "Request body too large", };
  }

  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, error: "Invalid JSON body", };
  }

  if (Buffer.byteLength(text, "utf8",) > maxBytes) {
    return { ok: false, error: "Request body too large", };
  }

  if (text.trim() === "") {
    return { ok: true, value: undefined, };
  }

  const parsed = safeJsonParse(text,);
  return parsed.ok ? { ok: true, value: parsed.value as unknown, } : { ok: false, error: "Invalid JSON body", };
}
