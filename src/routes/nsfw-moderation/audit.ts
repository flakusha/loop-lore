// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NSFW Moderation — audit log and GDPR export/delete routes.
 */
import { Elysia, } from "elysia";
import { NsfwModerationService, } from "../../nsfw/moderation-service";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { jsonResponse, parsePaginationParams, } from "../http-utils";
import { auditQuery, moderationServerError, requireAdminUsers, requireModerationReview, userIdParam, } from "./shared";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { nsfw: { moderation: { ...; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function auditRoutes(opts: HandlerOpts, prefix = "/api",) {
  const svc = new NsfwModerationService(opts.database,);

  return (
    new Elysia({ name: "nsfw-moderation-audit", },)
      .get(`${prefix}/nsfw/moderation/audit/:userId`, async (ctx,) => {
        const auth = requireModerationReview(ctx,);
        if (typeof auth !== "string") { return auth; }
        try {
          const pagination = parsePaginationParams(
            { size: ctx.query.limit, offset: ctx.query.offset, },
            { defaultPageSize: 100, },
          );

          if (pagination instanceof Response) { return pagination; }
          const { pageSize: limit, offset, } = pagination;
          const actions = await svc.getAuditLog(ctx.params.userId, { limit, offset, },);
          return jsonResponse({ ...SuccessResponse, data: actions, },);
        } catch (error: unknown) {
          return moderationServerError("get audit log failed", error,);
        }
      }, {
        params: userIdParam,
        query: auditQuery,
        response: { 200: SuccessResponse, 400: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      },)
      .get(`${prefix}/nsfw/moderation/export/:userId`, async (ctx,) => {
        // PII surface: require the elevated `admin.users` capability.
        const auth = requireAdminUsers(ctx,);
        if (typeof auth !== "string") { return auth; }
        try {
          // Access-log row is written inside the service so every
          // caller path (route, scripts, jobs) emits it.
          const data = await svc.exportUserData(ctx.params.userId, auth,);
          return jsonResponse({ ...SuccessResponse, data, },);
        } catch (error: unknown) {
          return moderationServerError("export user data failed", error,);
        }
      }, {
        params: userIdParam,
        response: { 200: SuccessResponse, 403: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      },)
      .delete(`${prefix}/nsfw/moderation/export/:userId`, async (ctx,) => {
        const auth = requireAdminUsers(ctx,);
        if (typeof auth !== "string") { return auth; }
        try {
          await svc.deleteUserData(ctx.params.userId, auth,);
          return jsonResponse(SuccessResponse,);
        } catch (error: unknown) {
          return moderationServerError("delete user data failed", error,);
        }
      }, {
        params: userIdParam,
        response: { 200: SuccessResponse, 403: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      },)
  );
}
