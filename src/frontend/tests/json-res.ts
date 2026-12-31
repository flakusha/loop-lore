// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared JSON response helper for frontend tests.
 *
 * Builds a `Response` carrying a JSON body, so suites can stub `apiFetch`
 * without repeating the same three-line factory.
 */

/**
 * Build a JSON `Response` with the given body and status.
 * @param body - JSON-serializable payload.
 * @param status - HTTP status code (default 200).
 * @returns A `Response` carrying the serialized body.
 */
export function jsonRes(body: unknown, status = 200,): Response {
  return Response.json(body, { status, },);
}
