// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { BlogService, } from "../../rpg/blog/service.js";
import { can, } from "../../users/permissions";
import {
  BlogPostStatusBody,
  ErrorResponse,
  Id,
  SuccessResponse,
} from "../../validation/schemas";
import { type HandlerOpts, } from "../actor-auth.js";
import { extractAuth, HttpStatus, jsonError, jsonResponse, } from "../http-utils.js";
import { requestAuth, } from "../http-utils/handler-context";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { blog: { comments: { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function blogModerationRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  const svc = new BlogService(database,);

  return new Elysia({ name: "blog-moderation", },)
    .patch(`${prefix}/blog/comments/:id/moderate`, async (ctx,) => {
      const { userRole, } = extractAuth(ctx,);
      const t = requestAuth(ctx,).t;
      if (!can(userRole, "admin.settings",)) {
        return jsonError({ message: "errors.forbidden", status: HttpStatus.Forbidden, t, },);
      }

      const status = ctx.body.status as never;
      if (!["visible", "hidden", "deleted",].includes(status,)) {
        return jsonError({
          message: "errors.invalidInput",
          status: HttpStatus.BadRequest,
          t,
        },);
      }

      const ok = await svc.moderateComment(ctx.params.id, status, {
        userId: extractAuth(ctx,).userId as string,
        role: userRole,
      },);

      if (!ok) {
        return jsonError({ message: "errors.notFound", status: HttpStatus.NotFound, t, },);
      }

      return jsonResponse({ success: true, },);
    }, {
      params: t.Object({ id: Id, },),
      body: BlogPostStatusBody,
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Moderate comment",
        description: "Set a comment's visibility status (visible, hidden, deleted). Admin only.",
        tags: ["Blog", "Moderation",],
      },
    },)
    .patch(`${prefix}/blog/posts/:id/moderate`, async (ctx,) => {
      const { userRole, userId, } = extractAuth(ctx,);
      const t = requestAuth(ctx,).t;
      if (!userId) {
        return jsonError({ message: "errors.unauthorized", status: HttpStatus.Unauthorized, t, },);
      }

      if (!can(userRole, "admin.settings",)) {
        return jsonError({ message: "errors.forbidden", status: HttpStatus.Forbidden, t, },);
      }

      const status = ctx.body.status as never;
      if (
        !["draft", "published", "hidden", "disabled",].includes(status,)
      ) {
        return jsonError({
          message: "errors.invalidInput",
          status: HttpStatus.BadRequest,
          t,
        },);
      }

      const updated = await svc.updatePost(
        ctx.params.id,
        { status: status, },
        userId,
        true,
      );

      if (!updated) {
        return jsonError({ message: "errors.notFound", status: HttpStatus.NotFound, t, },);
      }

      return jsonResponse({ success: true, post: updated, },);
    }, {
      params: t.Object({ id: Id, },),
      body: BlogPostStatusBody,
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Moderate blog post",
        description: "Set a blog post's status (draft, published, hidden, disabled). Admin only.",
        tags: ["Blog", "Moderation",],
      },
    },);
}
