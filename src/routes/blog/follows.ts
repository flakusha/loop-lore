// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { BlogService, } from "../../rpg/blog/service.js";
import { can, } from "../../users/permissions";
import {
  BlogPostResponse,
  ErrorResponse,
  ListResponse,
} from "../../validation/schemas";
import { type HandlerOpts, } from "../actor-auth.js";
import { extractAuth, HttpStatus, jsonError, jsonResponse, withUserAuth, } from "../http-utils.js";
import { requestAuth, } from "../http-utils/handler-context";
export const BlogFollowersListResponse = ListResponse(BlogPostResponse,);

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { blog: { follow: { ...; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function blogFollowRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  const svc = new BlogService(database,);

  return new Elysia({ name: "blog-follows", },)
    .post(`${prefix}/blog/follow/:authorId`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        await svc.follow(userId, ctx.params.authorId,);
        return jsonResponse({ success: true, },);
      },), {
      response: {
        200: t.Object({ success: t.Boolean(), },),
        401: ErrorResponse,
      },
      detail: {
        summary: "Follow author",
        description: "Follow a blog author to receive updates.",
        tags: ["Blog", "Follows",],
      },
    },)
    .delete(`${prefix}/blog/follow/:authorId`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        await svc.unfollow(userId, ctx.params.authorId,);
        return jsonResponse({ success: true, },);
      },), {
      response: {
        200: t.Object({ success: t.Boolean(), },),
        401: ErrorResponse,
      },
      detail: {
        summary: "Unfollow author",
        description: "Stop following a blog author.",
        tags: ["Blog", "Follows",],
      },
    },)
    .get(`${prefix}/blog/follow/:authorId/status`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const { following, } = await svc.getFollowStatus(userId, ctx.params.authorId,);
        return jsonResponse({ success: true, following, },);
      },), {
      response: {
        200: t.Object({ success: t.Boolean(), following: t.Boolean(), },),
        401: ErrorResponse,
      },
      detail: {
        summary: "Check follow status",
        description: "Check if the current user follows a specific author.",
        tags: ["Blog", "Follows",],
      },
    },)
    .get(`${prefix}/blog/authors/:authorId/followers`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const { userRole, } = extractAuth(ctx,);
        const t = requestAuth(ctx,).t;

        // The follower list is private data: only the author themselves
        // (or an admin) may enumerate it.
        // BUG-blog-followers-list-no-auth-reveals-follower-ids
        if (userId !== ctx.params.authorId && !can(userRole, "admin.settings",)) {
          return jsonError({ message: "errors.forbidden", status: HttpStatus.Forbidden, t, },);
        }

        const followers = await svc.getFollowers(ctx.params.authorId,);
        return jsonResponse({ success: true, followers, count: followers.length, },);
      },), {
      response: {
        200: t.Object({ success: t.Boolean(), followers: t.Array(t.String(),), count: t.Number(), },),
        401: ErrorResponse,
        403: ErrorResponse,
      },
      detail: {
        summary: "List author followers",
        description: "List all followers of a blog author. Only the author or an admin may view this.",
        tags: ["Blog", "Follows",],
      },
    },);
}
