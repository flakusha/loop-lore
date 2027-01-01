// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Safe-mode write gate. When safe mode is active, mutating HTTP methods get
 * 503; reads (GET/HEAD/OPTIONS) and the health probes continue to serve. The
 * gate is checked centrally in the request handler so every route — including
 * plugins — is covered without touching each one.
 */
import { HttpStatus, jsonError, } from "../routes/http-utils";
import { getIntegrityState, } from "./state";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE",],);

/** Recovery endpoints: the one POST that must stay reachable in safe mode, or
 * the mode locks itself out (operator can never acknowledge). Exact paths — a
 * suffix match would exempt unrelated paths that merely end the same way. */
const RECOVER_PATHS = new Set([
  "/api/admin/integrity/recover",
  "/api/v1/admin/integrity/recover",
],);

/** Ignore ONE trailing slash so `/x/` and `/x` are the same route. Nothing
 * else is normalized: root, doubled slashes, case and query stay untouched. */
function withoutTrailingSlash(pathname: string,): string {
  return pathname.length > 1 && pathname.endsWith("/",) ? pathname.slice(0, -1,) : pathname;
}

/**
 * Whether this request must be rejected under safe mode.
 * @param method - HTTP method.
 * @param pathname - Request pathname; the integrity-recover POST is exempt.
 */
export function isWriteBlocked(method: string, pathname?: string,): boolean {
  if (
    pathname !== undefined && RECOVER_PATHS.has(withoutTrailingSlash(pathname,),) &&
    method.toUpperCase() === "POST"
  ) {
    return false;
  }

  return getIntegrityState().safeMode && WRITE_METHODS.has(method.toUpperCase(),);
}

/** 503 response for a write rejected by safe mode. */
export function safeModeResponse(): Response {
  return jsonError({
    message:
      "Service in safe mode: writes disabled after integrity failure. Read endpoints remain available; an operator must acknowledge recovery.",
    status: HttpStatus.ServiceUnavailable,
  },);
}
