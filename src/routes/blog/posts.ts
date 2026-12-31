// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { BlogService, } from "../../rpg/blog/service.js";
import { BlogPostStatus, BlogPostVisibility, } from "../../rpg/blog/service/types";
import { can, } from "../../users/permissions";
import {
  BlogPostCreateBody,
  BlogPostResponse,
  BlogPostUpdateBody,
  ErrorResponse,
  Id,
  ListResponse,
} from "../../validation/schemas";
import { type HandlerOpts, } from "../actor-auth.js";
import { extractAuth, HttpStatus, jsonError, jsonResponse, withUserAuth, } from "../http-utils.js";
import { requestAuth, } from "../http-utils/handler-context";
import { markdownResponse, wantsMarkdown, } from "../http-utils/markdown-negotiation";
import { isReadablePost, } from "./post-read-policy.js";

/** Filter shape accepted by BlogService.listPosts. */
type ListFilters = Parameters<InstanceType<typeof BlogService>["listPosts"]>[0];
export const BlogPostListResponse = ListResponse(BlogPostResponse,);

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { blog: { posts: { post: { ...; }; }; }; }; } & { ...; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function blogPostRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  const svc = new BlogService(database,);

  return new Elysia({ name: "blog-posts", },)
    .post(`${prefix}/blog/posts`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const b = ctx.body as typeof ctx.body & {
          author_type?: string;
          tags?: unknown;
          scheduled_at?: string | null;
          metadata?: Record<string, unknown>;
        };

        const post = await svc.createPost({
          author_id: userId,
          title: b.title,
          body: b.body,
          visibility: b.visibility as never,
          author_type: b.author_type as never,
          category: b.category,
          world_id: b.world_id,
          character_id: b.character_id,
          tags: b.tags as never,
          scheduled_at: b.scheduled_at as never,
          metadata: b.metadata as never,
        },);

        return jsonResponse({ success: true, post, },);
      },), {
      body: BlogPostCreateBody,
      response: {
        200: t.Object({ success: t.Boolean(), post: t.Any(), },),
        401: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Create blog post",
        description: "Create a new blog post with title, body, and optional metadata.",
        tags: ["Blog",],
      },
    },)
    .get(`${prefix}/blog/posts/:id`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const { userRole, } = extractAuth(ctx,);
        const t = requestAuth(ctx,).t;

        // `.md` suffix alias: /blog/posts/:id.md is the markdown
        // representation of the same post (no separate route).
        const mdSuffix = ctx.params.id.endsWith(".md",);
        const postId = mdSuffix ? ctx.params.id.slice(0, -3,) : ctx.params.id;
        const post = await svc.getPost(postId,);
        if (post === undefined) {
          return jsonError({ message: "errors.notFound", status: HttpStatus.NotFound, t, },);
        }

        // Row-level read policy (BUG-blog-post-get-bypasses-visibility-policy):
        // see isReadablePost — denied rows answer 404 (not 403) so post
        // existence is not leaked.
        if (!isReadablePost(post, userId, can(userRole, "admin.settings",),)) {
          return jsonError({ message: "errors.notFound", status: HttpStatus.NotFound, t, },);
        }

        await svc.incrementViewCount(post.id,);

        // Markdown negotiation (PLAN-markdown-negotiation-p4p5): same read
        // policy + view-count side effect; only serialization differs.
        // Errors above stay in the JSON envelope regardless of Accept.
        if (mdSuffix || wantsMarkdown(ctx.request, (ctx.query as Record<string, string> | undefined)?.format,)) {
          return markdownResponse(`# ${post.title}\n\n${post.body}`, { request: ctx.request, },);
        }

        return jsonResponse({ success: true, post, },);
      },), {
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Get blog post",
        description:
          "Get a single blog post by ID and increment its view count. Honors Accept: text/markdown (or ?format=markdown) with a text/markdown representation.",
        tags: ["Blog",],
      },
    },)
    .get(`${prefix}/blog/posts`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const { userRole, } = extractAuth(ctx,);
        const query = ctx.query as Record<string, string>;
        const limit = query.limit ? Number(query.limit,) : undefined;
        const offset = query.offset ? Number(query.offset,) : undefined;
        // List policy (BUG-blog-comments-post-accepts-non-public-posts —
        // client-controlled ?visibility=/?status= passthrough): non-admin
        // callers may never widen the result set past the row-level read
        // policy. Branches:
        // - admin: full filter power;
        // - visibility=followers: the follower feed (followers-only posts of
        //   followed authors; userId scopes the author set);
        // - author_id=self: the author's own management view (any status);
        // - otherwise: public browse — public+published only.
        let filters: ListFilters;
        if (can(userRole, "admin.settings",)) {
          filters = {
            author_id: query.author_id,
            visibility: query.visibility as BlogPostVisibility | undefined,
            status: query.status as BlogPostStatus | undefined,
            category: query.category,
            world_id: query.world_id,
            limit,
            offset,
            userId,
          };
        } else if (query.visibility === BlogPostVisibility.Followers) {
          filters = {
            visibility: BlogPostVisibility.Followers,
            userId,
            category: query.category,
            world_id: query.world_id,
            limit,
            offset,
          };
        } else if (query.author_id === userId) {
          filters = {
            author_id: userId,
            visibility: query.visibility as BlogPostVisibility | undefined,
            status: query.status as BlogPostStatus | undefined,
            category: query.category,
            world_id: query.world_id,
            limit,
            offset,
          };
        } else {
          filters = {
            author_id: query.author_id,
            visibility: BlogPostVisibility.Public,
            status: BlogPostStatus.Published,
            category: query.category,
            world_id: query.world_id,
            limit,
            offset,
          };
        }

        const posts = await svc.listPosts(filters,);
        return jsonResponse({ success: true, posts, count: posts.length, },);
      },), {
      response: {
        200: t.Object({ success: t.Boolean(), posts: t.Array(t.Any(),), count: t.Number(), },),
      },
      detail: {
        summary: "List blog posts",
        description: "List blog posts with optional filters for author, visibility, status, category, and world.",
        tags: ["Blog",],
      },
    },)
    .patch(`${prefix}/blog/posts/:id`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const { userRole, } = extractAuth(ctx,);
        const t = requestAuth(ctx,).t;
        const isAdmin = can(userRole, "admin.settings",);

        const b = ctx.body as typeof ctx.body & { tags?: unknown; metadata?: Record<string, unknown> };
        const updated = await svc.updatePost(
          ctx.params.id,
          {
            title: b.title,
            body: b.body,
            visibility: b.visibility as never,
            status: b.status as never,
            category: b.category,
            tags: b.tags as never,
            metadata: b.metadata as never,
          },
          userId,
          isAdmin,
        );

        if (!updated) {
          return jsonError({ message: "errors.notFound", status: HttpStatus.NotFound, t, },);
        }

        return jsonResponse({ success: true, post: updated, },);
      },), {
      params: t.Object({ id: Id, },),
      body: BlogPostUpdateBody,
      response: {
        200: t.Object({ success: t.Boolean(), post: t.Any(), },),
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Update blog post",
        description: "Update a blog post. Only the author or an admin can update.",
        tags: ["Blog",],
      },
    },)
    .delete(`${prefix}/blog/posts/:id`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const { userRole, } = extractAuth(ctx,);
        const t = requestAuth(ctx,).t;
        const isAdmin = can(userRole, "admin.settings",);

        const ok = await svc.deletePost(ctx.params.id, userId, isAdmin,);
        if (!ok) {
          return jsonError({ message: "errors.notFound", status: HttpStatus.NotFound, t, },);
        }

        return jsonResponse({ success: true, },);
      },), {
      response: {
        200: t.Object({ success: t.Boolean(), },),
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Delete blog post",
        description: "Delete a blog post. Only the author or an admin can delete.",
        tags: ["Blog",],
      },
    },);
}
