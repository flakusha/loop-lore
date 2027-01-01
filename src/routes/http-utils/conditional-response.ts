// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Conditional JSON responses — weak ETag derivation and If-None-Match handling
 * for revalidatable JSON reads. Generalized from the negotiated-markdown
 * pattern in `markdown-negotiation.ts` so JSON routes can opt in without
 * duplicating the validator logic.
 */
import { blake3Hash, } from "../../native/blake3";
import { safeJsonStringify, } from "../../utils";

const encoder = new TextEncoder();

/**
 * Weak ETag for a serialized body: first 32 hex chars (16 bytes) of the
 * BLAKE3 digest over the UTF-8 bytes, in weak form `W/"…"`.
 * @param body - the exact serialized response body
 * @returns the weak ETag value
 */
export function weakEtag(body: string,): string {
  const digest = blake3Hash(encoder.encode(body,),);
  let hex = "";
  for (let i = 0; i < 16; i++) {
    hex += digest[i]!.toString(16,).padStart(2, "0",);
  }

  return `W/"${hex}"`;
}

/**
 * Whether the request `If-None-Match` header matches `etag` (or is `*`).
 * Strict string match is safe here because the server emits a single weak
 * ETag per representation and the browser echoes that exact string back,
 * so weak comparison would be a no-op (mirrors `src/server/static-files.ts`).
 * @param request - the incoming request
 * @param etag - the ETag emitted for the current representation
 * @returns true when the header matches, so a 304 may be served
 */
export function isNotModified(request: Request, etag: string,): boolean {
  const ifNoneMatch = request.headers.get("if-none-match",);
  if (ifNoneMatch === null) { return false; }

  // RFC 7232: If-None-Match may be a comma-separated ETag list or "*".
  return ifNoneMatch.trim() === "*" ||
    ifNoneMatch.split(",",).some((candidate,) => candidate.trim() === etag);
}

/**
 * JSON response with a weak ETag and conditional-request support: a matching
 * `If-None-Match` yields a bodiless 304, otherwise the serialized body is
 * served with 200. Both outcomes carry the ETag and the given Cache-Control
 * (plus Vary when provided).
 * @param request - the incoming request, consulted for `If-None-Match`
 * @param body - the JSON payload; `undefined` serializes as `null`
 * @param opts - cache policy for this representation
 * @param opts.cacheControl - value for the `Cache-Control` response header
 * @param opts.vary - optional header names for the `Vary` response header
 * @returns a 200 JSON response, or a bodiless 304 when the validator matches
 */
export function conditionalJsonResponse(
  request: Request,
  body: unknown,
  opts: { cacheControl: string; vary?: readonly string[] },
): Response {
  const stringified = safeJsonStringify(body,);
  const serialized = body === undefined || !stringified.ok || stringified.value === undefined
    ? "null"
    : stringified.value;

  const etag = weakEtag(serialized,);
  const headers: Record<string, string> = {
    ETag: etag,
    "Cache-Control": opts.cacheControl,
  };

  if (opts.vary !== undefined && opts.vary.length > 0) { headers["Vary"] = opts.vary.join(", ",); }

  if (isNotModified(request, etag,)) {
    return new Response(null, { status: 304, headers, },);
  }

  return new Response(serialized, {
    status: 200,
    headers: { "Content-Type": "application/json", ...headers, },
  },);
}
