// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * System Info Endpoint
 *
 * GET /api/system/info — Returns minimal server identity.
 * No authentication required (safe public metadata), so the body carries
 * no secrets, no config, and no upstream error text.
 *
 * Mounted unversioned at /api (same as health) and versioned at /api/v1
 * by the v1 barrel.
 */
import { Elysia, t, } from "elysia";
import { computeBuildIdentity, } from "../build/identity";
import { APP_VERSION, } from "../config/constants";
import { ErrorResponse, } from "../validation/schemas";
import { jsonResponse, } from "./http-utils";
import type { ConfigHandlerOpts, } from "./http-utils/handler-context";

/**
 * @param _opts
 * @param _opts.config
 * @param prefix - route prefix; defaults to the unversioned `/api` surface
 * @returns {Elysia}
 */
export function systemInfoRoutes(_opts: ConfigHandlerOpts, prefix = "/api",): Elysia {
  return new Elysia().get(`${prefix}/system/info`, async () => {
    let buildId: string | undefined;
    try {
      const id = await computeBuildIdentity();
      buildId = id.buildHashShort;
    } catch {
      // build identity unavailable — omit rather than leak errors
    }

    return jsonResponse({
      name: "loop-lore",
      version: APP_VERSION,
      ...(buildId ? { buildId, } : {}),
      nodeRole: _opts.config?.federation?.nodeRole ?? "instance",
    },);
  }, {
    response: {
      200: t.Object({
        name: t.String(),
        version: t.String(),
        buildId: t.Optional(t.String(),),
        nodeRole: t.String(),
      },),
      401: ErrorResponse,
    },
    detail: {
      summary: "System info",
      description: "Returns minimal server identity. No secrets, no authentication required.",
      tags: ["System",],
    },
  },);
}
