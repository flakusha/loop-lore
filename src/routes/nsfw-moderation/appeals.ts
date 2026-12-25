// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NSFW Moderation — moderation-action appeal routes.
 *
 * Security posture:
 *   - POST   /api/nsfw/moderation/appeals        (self)         — submit
 *   - GET    /api/nsfw/moderation/appeals/me     (self)         — list own
 *   - GET    /api/nsfw/moderation/appeals/pending (admin)       — pending queue
 *   - PUT    /api/nsfw/moderation/appeals/:id/review (admin)    — approve/deny
 *   - POST   /api/nsfw/moderation/appeals/:id/execute (admin)   — execute reversal
 *
 * Auth: each handler pulls `ctx.userId` via the session-derived
 * guards in `./shared`. The reviewer (`reviewedBy`) and executor
 * (`executedBy`) are taken from the authenticated session, never the
 * request body. The reversal endpoint enforces `admin.users` and
 * refuses to run when the executor is the admin who approved the
 * appeal (dual-admin confirmation; the approver is read from the
 * appeal row, so a forged body field cannot bypass it — see
 * `BUG-nsfw-appeal-approvedby-taken-from-request-body`).
 */
import { Elysia, t, } from "elysia";
import { NsfwModerationService, } from "../../nsfw/moderation-service";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { jsonError, jsonResponse, parsePaginationParams, requireAuth, requireUserId, } from "../http-utils";
import { moderationClientError, moderationServerError, requireAdminUsers, requireModerationReview, } from "./shared";
import type { HandlerOpts, } from "./types";

/** Reject any extra fields on body schemas. */
const CLOSED = { additionalProperties: false, };
export const appealIdParam = t.Object({ id: t.String(), },);
export const submitAppealBody = t.Object({
  actionId: t.String(),
  reason: t.String({ minLength: 1, maxLength: 2000, },),
}, CLOSED,);
export const reviewAppealBody = t.Object({
  status: t.Union([t.Literal("approved",), t.Literal("denied",),],),
  reviewNote: t.String({ minLength: 1, maxLength: 2000, },),
}, CLOSED,);

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { nsfw: { moderation: { ...; }; }; }; } & { ...; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function appealsRoutes(opts: HandlerOpts, prefix = "/api",) {
  const svc = new NsfwModerationService(opts.database,);

  return (
    new Elysia({ name: "nsfw-moderation-appeals", },)
      // Submit — any authenticated user can submit an appeal for an
      // action that targeted them. The service does NOT verify the
      // caller owns `actionId`; we enforce that here.
      .post(`${prefix}/nsfw/moderation/appeals`, async (ctx,) => {
        const auth = requireAuth(ctx,);
        if (auth instanceof Response) { return auth; }
        const { userId, userRole, } = auth;
        const { actionId, reason, } = ctx.body as { actionId: string; reason: string };
        try {
          // Caller MUST own the action they're appealing, OR be an admin.
          const isAdmin = userRole === "admin" || userRole === "solo" || userRole === "tester";
          if (!isAdmin) {
            const action = await opts.database
              .selectFrom("moderation_actions",)
              .select("target_user_id",)
              .where("id", "=", actionId,)
              .where("deleted_at", "is", null,)
              .executeTakeFirst();

            if (!action || action.target_user_id !== userId) {
              return jsonError("Cannot appeal an action that does not target the caller", 403,);
            }
          }

          const result = await svc.submitAppeal(userId, actionId, reason,);
          return jsonResponse({ ...SuccessResponse, data: result, },);
        } catch (error: unknown) {
          return moderationClientError("submit appeal failed", error,);
        }
      }, {
        body: submitAppealBody,
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
          500: ErrorResponse,
        },
      },)
      // List own appeals — caller only.
      .get(`${prefix}/nsfw/moderation/appeals/me`, async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        try {
          const appeals = await svc.getUserAppeals(userId,);
          return jsonResponse({ ...SuccessResponse, data: appeals, },);
        } catch (error: unknown) {
          return moderationServerError("list own appeals failed", error,);
        }
      }, { response: { 200: SuccessResponse, 500: ErrorResponse, }, },)
      // Pending queue — admin/moderator only.
      .get(`${prefix}/nsfw/moderation/appeals/pending`, async (ctx,) => {
        const auth = requireModerationReview(ctx,);
        if (typeof auth !== "string") { return auth; }
        try {
          const pagination = parsePaginationParams(
            { size: ctx.query.limit, },
            { defaultPageSize: 50, maxPageSize: 100, },
          );

          if (pagination instanceof Response) { return pagination; }

          const appeals = await svc.getPendingAppeals(pagination.pageSize,);
          return jsonResponse({ ...SuccessResponse, data: appeals, },);
        } catch (error: unknown) {
          return moderationServerError("list pending appeals failed", error,);
        }
      }, {
        query: t.Object({ limit: t.Optional(t.String(),), },),
        response: { 200: SuccessResponse, 400: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      },)
      // Review (approve/deny) — admin/moderator only. Caller is the reviewer.
      .put(`${prefix}/nsfw/moderation/appeals/:id/review`, async (ctx,) => {
        const auth = requireModerationReview(ctx,);
        if (typeof auth !== "string") { return auth; }
        try {
          const { status, reviewNote, } = ctx.body as { status: "approved" | "denied"; reviewNote: string };
          await svc.reviewAppeal(ctx.params.id, auth, status, reviewNote,);
          return jsonResponse(SuccessResponse,);
        } catch (error: unknown) {
          return moderationClientError("review appeal failed", error,);
        }
      }, {
        params: appealIdParam,
        body: reviewAppealBody,
        response: { 200: SuccessResponse, 400: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      },)
      // Execute reversal — `admin.users` capability AND the executor MUST NOT
      // be the admin who approved the appeal. Both identities are server-side:
      // the executor comes from the session, the approver from the appeal row.
      .post(`${prefix}/nsfw/moderation/appeals/:id/execute`, async (ctx,) => {
        const auth = requireAdminUsers(ctx,);
        if (typeof auth !== "string") { return auth; }
        try {
          await svc.executeReversal(ctx.params.id, auth,);
          return jsonResponse(SuccessResponse,);
        } catch (error: unknown) {
          return moderationClientError("execute appeal reversal failed", error,);
        }
      }, {
        params: appealIdParam,
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
          500: ErrorResponse,
        },
      },)
  );
}
