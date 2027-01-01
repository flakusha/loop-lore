// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { getScheduler, } from "../../cron/registry";
import { getChildLogger, } from "../../logger";
import { can, } from "../../users/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, extractAuth, HttpStatus, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";

/**
 * @param _opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { admin: { cron: { jobs: { ...; }; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function cronRoutes(_opts: AdminRouteOpts, prefix = "/api",) {
  const requireAdmin = (ctx: unknown,) => {
    const auth = requestAuth(ctx,);
    if (!can(auth.userRole, "admin.system",)) {
      return jsonError({
        message: auth.t?.("admin.adminAccessRequired",) ?? "Admin access required",
        status: HttpStatus.Forbidden,
        code: ErrorCode.Forbidden,
      },);
    }

    const scheduler = getScheduler();
    if (!scheduler) {
      return jsonError({
        message: "Scheduler not running",
        status: HttpStatus.ServiceUnavailable,
        code: ErrorCode.ServiceUnavailable,
      },);
    }

    return scheduler;
  };

  return (
    new Elysia({ name: "admin-cron", },)
      // ── Job status list ────────────────────────────────
      .get(`${prefix}/admin/cron/jobs`, async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        extractAuth(ctx,);
        const scheduler = requireAdmin(ctx,);
        if (scheduler instanceof Response) { return scheduler; }
        return jsonResponse(scheduler.getStatus(),);
      }, {
        response: {
          200: t.Any(),
          401: ErrorResponse,
          403: ErrorResponse,
          503: ErrorResponse,
        },
      },)
      // ── Manual job trigger ─────────────────────────────
      .post(`${prefix}/admin/cron/jobs/:name/run`, async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        extractAuth(ctx,);
        const scheduler = requireAdmin(ctx,);
        if (scheduler instanceof Response) { return scheduler; }
        const name = String(ctx.params?.name ?? "",);
        try {
          const result = await scheduler.runOnce(name,);
          return jsonResponse({ name, result: result ?? null, },);
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error,);
          if (message.startsWith("Unknown cron job",)) {
            return jsonError({
              message,
              status: HttpStatus.NotFound,
              code: ErrorCode.NotFound,
            },);
          }

          getChildLogger("admin.cron",)?.error("cron job run failed", error instanceof Error ? error : undefined,);
          return jsonError({
            message: "Internal server error",
            status: HttpStatus.InternalServerError,
            code: ErrorCode.ServerError,
          },);
        }
      }, {
        response: {
          200: t.Any(),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          500: ErrorResponse,
          503: ErrorResponse,
        },
      },)
  );
}
