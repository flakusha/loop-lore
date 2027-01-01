// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GET /api/admin/backends/preflight - read-only backend availability rows.
 *
 * Mirrors the lolo backends report: resolves configured binary overrides and
 * ComfyUI base URL, then runs the existing preflight probe (URL backends get
 * a bounded 1s health check). Response rows never include binary contents or
 * secrets.
 */

import { Elysia, } from "elysia";
import { preflight as runPreflight, type PreflightOptions, type PreflightRow, } from "../../services/backends";
import { AdminBackendsPreflightResponse, ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, requirePermissionUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";

export interface BackendsRouteOpts extends AdminRouteOpts {
  /** Test seam; production uses the live backend probe. */
  preflight?: (options: PreflightOptions,) => Promise<PreflightRow[]>;
}

/**
 * @param opts - admin route options with optional preflight seam
 * @param prefix - route prefix
 * @returns Elysia plugin exposing the backend preflight rows
 */
export function backendsRoutes(opts: BackendsRouteOpts, prefix = "/api",) {
  return (
    new Elysia({ name: "admin-backends", },)
      .get(`${prefix}/admin/backends/preflight`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const start = opts.config.generation?.autoStart;
        const report = await (opts.preflight ?? runPreflight)({
          binaryPaths: {
            "llama-server": start?.llamaCpp?.binaryPath,
            "sd-server": start?.sdCpp?.binaryPath,
            "llama-swap": start?.llamaSwap?.binaryPath,
            honkbox: start?.honkbox?.binaryPath,
          },
          ...(start?.comfyui?.baseUrl ? { urls: { comfyui: start.comfyui.baseUrl, }, } : {}),
        },);

        return jsonResponse({ backends: report, },);
      }, {
        detail: {
          summary: "Backend availability preflight",
          description: "Reports the resolved status of each provisioned backend (builtin, found, missing, reachable, " +
            "unreachable, unavailable, disabled, invalid-config) with an operator hint for missing or unreachable " +
            "backends. Mirrors `lolo backends --json`; configured binary paths and base URLs stay server-side.",
          tags: ["Admin",],
        },
        response: {
          200: AdminBackendsPreflightResponse,
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
  );
}
