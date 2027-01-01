// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GET /api/admin/blender-status - selected Blender backend plus the cached
 * local capability verdict.
 *
 * The route never takes a binary path or flags from HTTP input; discovery
 * resolves `blender` from the configured override or PATH inside the bridge
 * boundary.
 */

import { Elysia, t, } from "elysia";
import { type BlenderDiscoverySnapshot, discoverBlender, } from "../../blender/discovery";
import { findBinary, } from "../../services/external-server-utils";
import { ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, requirePermissionUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";

export interface BlenderStatusRouteOpts extends AdminRouteOpts {
  /** Test seam; production uses the cached module-level discovery. */
  discover?: () => Promise<BlenderDiscoverySnapshot>;
}

const BlenderStatusResponse = t.Object({
  backend: t.Union([t.Literal("honkbox",), t.Literal("local",), t.Literal("none",),],),
  probedAt: t.String(),
  binary: t.Union([t.String(), t.Null(),],),
  ok: t.Boolean(),
  status: t.Union([
    t.Literal("unavailable",),
    t.Literal("timeout",),
    t.Literal("unsupported",),
    t.Literal("malformed",),
    t.Null(),
  ],),
  message: t.String(),
  version: t.Union([t.String(), t.Null(),],),
  stages: t.Array(t.String(),),
  supported: t.Boolean(),
  provenance: t.Union([
    t.Object({
      binary: t.String(),
      version: t.String(),
      scriptDigest: t.String(),
      startedAt: t.String(),
      durationMs: t.Number(),
      exitCode: t.Union([t.Integer(), t.Null(),],),
      timedOut: t.Boolean(),
    },),
    t.Null(),
  ],),
},);

/**
 * @param opts - admin route options with optional discovery seam
 * @param prefix - route prefix
 * @returns Elysia plugin exposing the selected backend and local verdict
 */
export function blenderStatusRoutes(opts: BlenderStatusRouteOpts, prefix = "/api",) {
  return (
    new Elysia({ name: "admin-blender-status", },)
      .get(`${prefix}/admin/blender-status`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const binaryPath = opts.config.integrations.blender.binaryPath;
        const snapshot = await (opts.discover ??
          (() =>
            discoverBlender({
              findBinary: (type,) => findBinary(type, { binaryPath: binaryPath === "" ? null : binaryPath, },),
            },)))();

        return jsonResponse({
          ...snapshot,
          backend: opts.config.integrations.blender.backend,
          stages: [...snapshot.stages,],
        },);
      }, {
        detail: {
          summary: "Blender backend and local binary status",
          description: "Reports the selected Blender backend (honkbox, local or none) and the pinned-version " +
            "capability verdict for the local Blender binary, including structured failure reasons. The local " +
            "result is cached until an explicit refresh; no flags or binary paths are accepted from HTTP input.",
          tags: ["Admin", "Creative tools",],
        },
        response: {
          200: BlenderStatusResponse,
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
  );
}
