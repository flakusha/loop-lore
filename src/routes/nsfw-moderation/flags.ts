// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NSFW Moderation — content flag routes: report, queue, resolve.
 *
 * Security posture:
 *   - `GET /flags` returns the redacted `FlagQueueView` projection: no
 *     `reporterId`, `description`, `chatId`, `worldId`, or `contentId`. The
 *     reporter is represented by `reporterHash` (HMAC-derived).
 *   - `limit` is server-side capped at 100 via `clampFlagLimit`.
 *   - `resolveFlag` returns `ResolvedFlagView` (no reporter PII, no content
 *     ids).
 *   - `description` is length-capped at creation by `checkDescriptionLength`.
 */
import { Elysia, t, } from "elysia";
import { clampFlagLimit, NsfwModerationService, toQueueView, toResolvedView, } from "../../nsfw/moderation-service";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { jsonResponse, parsePaginationParams, requireUserId, } from "../http-utils";
import {
  flagBody,
  flagQuery,
  moderationClientError,
  moderationServerError,
  requireModerationAction,
  requireModerationReview,
  resolveFlagBody,
} from "./shared";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { nsfw: { moderation: { ...; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function flagsRoutes(opts: HandlerOpts, prefix = "/api",) {
  const svc = new NsfwModerationService(opts.database,);
  const configured = opts.config?.nsfw;

  return (
    new Elysia({ name: "nsfw-moderation-flags", },)
      .post(`${prefix}/nsfw/moderation/flags`, async (ctx,) => {
        const reporterId = requireUserId(ctx,);
        if (typeof reporterId !== "string") { return reporterId; }
        try {
          const { contentType, contentId, chatId, worldId, flagReason, description, } = ctx.body;
          const flag = await svc.flagContent({
            reporterId,
            contentType,
            contentId,
            chatId,
            worldId,
            flagReason,
            description,
          },);

          // Return a redacted view (reporter hash, no chatId/worldId/contentId/description).
          const view = toQueueView(flag, configured,);
          return jsonResponse({
            ...SuccessResponse,
            data: { id: view.id, status: view.status, reporterHash: view.reporterHash, },
          },);
        } catch (error: unknown) {
          return moderationClientError("flag content failed", error,);
        }
      }, {
        body: flagBody,
        response: { 200: SuccessResponse, 400: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      },)
      .get(`${prefix}/nsfw/moderation/flags`, async (ctx,) => {
        const auth = requireModerationReview(ctx,);
        if (typeof auth !== "string") { return auth; }
        try {
          const status = (ctx.query.status as string) ?? "pending";
          const pagination = parsePaginationParams(
            { size: ctx.query.limit, offset: ctx.query.offset, },
            { defaultPageSize: 50, },
          );

          if (pagination instanceof Response) { return pagination; }
          const limit = clampFlagLimit(pagination.pageSize,);
          const offset = pagination.offset;
          const result = await svc.getFlagQueue({ status, limit, offset, },);
          // Strip reporter PII and contextual ids — only the redacted view is exposed.
          const flags = result.flags.map((f,) => toQueueView(f, configured,));
          return jsonResponse({ ...SuccessResponse, data: { flags, total: result.total, }, },);
        } catch (error: unknown) {
          return moderationServerError("list flag queue failed", error,);
        }
      }, {
        query: flagQuery,
        response: { 200: SuccessResponse, 400: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      },)
      .put(`${prefix}/nsfw/moderation/flags/:id`, async (ctx,) => {
        const adminId = requireModerationAction(ctx,);
        if (typeof adminId !== "string") { return adminId; }
        try {
          const { resolution, status, } = ctx.body;
          const flag = await svc.resolveFlag(ctx.params.id, adminId, resolution, status,);
          // Return a minimal ResolvedFlagView — no reporter PII, no content ids.
          const view = toResolvedView(flag,);
          return jsonResponse({ ...SuccessResponse, data: view, },);
        } catch (error: unknown) {
          return moderationClientError("resolve flag failed", error,);
        }
      }, {
        params: t.Object({ id: t.String(), },),
        body: resolveFlagBody,
        response: { 200: SuccessResponse, 400: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      },)
  );
}
