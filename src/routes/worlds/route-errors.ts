// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Typed domain errors shared by the world routes.
 *
 * Only expected domain rejections get a curated 400/404; every other failure
 * is logged server-side and answered with a static 500.
 */
import { getLogger, } from "../../logger";
import { HttpStatus, internalError, jsonError, } from "../http-utils";

/** Machine-readable reason for a world-route domain rejection. */
export type WorldRouteErrorCode = "not_found" | "invalid";

/** Expected domain failure detected at a world route boundary. */
export class WorldRouteError extends Error {
  override readonly name = "WorldRouteError";

  /**
   * @param code - `not_found` maps to 404, `invalid` to 400
   * @param message - static client-safe detail
   */
  constructor(public readonly code: WorldRouteErrorCode, message: string,) {
    super(message,);
  }
}

/**
 * Map a route failure to its response: typed domain errors get their curated
 * status and static message; anything else is logged and returned as a static
 * 500 so driver/exception text never reaches the client.
 * @param error - caught value
 * @param operation - what failed (log only, never sent on the wire)
 * @returns Response
 */
export function worldRouteErrorResponse(error: unknown, operation: string,): Response {
  if (error instanceof WorldRouteError) {
    return jsonError({
      message: error.message,
      status: error.code === "not_found" ? HttpStatus.NotFound : HttpStatus.BadRequest,
    },);
  }

  return internalError(getLogger(), operation, error,);
}
