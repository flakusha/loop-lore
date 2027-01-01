// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { adminViewGuard, } from "../../middleware/admin-gate";
import { requirePermission, } from "../../middleware/permissions";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { requestAuth, } from "../http-utils/handler-context";
import { ALLOWED_VIEWS, } from "./constants";
import { serveEguiFrontendPage, } from "./egui";
import { serveNsfwModerationAudit, } from "./nsfw-audit";
import {
  serveCharacterChat,
  serveCharacterChatList,
  serveCharacterEdit,
  serveView,
  serveWorldDetail,
  serveWorldEdit,
  serveWorldsList,
} from "./view-serving";

/**
 * @param database
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { character: { ":slug": { get: { ...; }; }; }; } & ... 8 more ... & { ...; }, { ...; }, { ...; }>}
 */
/** HX-Request header decides fragment vs full layout. */
function isHtmxRequest(ctx: { request: Request },): boolean {
  return ctx.request.headers.get("HX-Request",) === "true";
}

/** Render the served view, or the router's plain 404 when it is missing. */
function served(result: Response | null,): Response {
  return result ?? new Response("Not found", { status: 404, },);
}

export function pagesRoutes(database: Kysely<DB>,) {
  const nsfwGuard = requirePermission("admin.system",);
  return new Elysia({ name: "views-pages", },)
    // ── Character routes ───────────────────────────────────────
    .get("/character/:slug", (ctx,) => {
      const isHtmx = isHtmxRequest(ctx,);
      const auth = requestAuth(ctx,);
      const result = serveCharacterChatList(ctx.params.slug, isHtmx, auth.userId, auth.sessionId, ctx.request,);
      return served(result,);
    }, {
      response: { 200: SuccessResponse, 404: t.String(), },
    },)
    .get("/character/:slug/edit", async (ctx,) => {
      const isHtmx = isHtmxRequest(ctx,);
      const auth = requestAuth(ctx,);
      const result = await serveCharacterEdit(
        ctx.params.slug,
        database,
        isHtmx,
        auth.userId,
        auth.sessionId,
        ctx.request,
        auth.t,
      );

      return served(result,);
    }, {
      response: { 200: SuccessResponse, 404: t.String(), },
    },)
    .get("/character/:slug/:chatId", (ctx,) => {
      const isHtmx = isHtmxRequest(ctx,);
      const auth = requestAuth(ctx,);
      const result = serveCharacterChat(
        ctx.params.slug,
        ctx.params.chatId,
        isHtmx,
        auth.userId,
        auth.sessionId,
        ctx.request,
      );

      return served(result,);
    }, {
      response: { 200: SuccessResponse, 404: t.String(), },
    },)
    .get("/characters/:id/edit", async (ctx,) => {
      const isHtmx = isHtmxRequest(ctx,);
      const auth = requestAuth(ctx,);
      const result = await serveCharacterEdit(
        ctx.params.id,
        database,
        isHtmx,
        auth.userId,
        auth.sessionId,
        ctx.request,
        auth.t,
      );

      return served(result,);
    }, {
      response: { 200: SuccessResponse, 404: t.String(), },
    },)
    // ── World routes ───────────────────────────────────────────
    .get("/worlds", (ctx,) => {
      const isHtmx = isHtmxRequest(ctx,);
      const auth = requestAuth(ctx,);
      const result = serveWorldsList(isHtmx, auth.userId, auth.sessionId, ctx.request, auth.t,);
      return served(result,);
    }, {
      response: { 200: SuccessResponse, 404: t.String(), },
    },)
    .get("/worlds/:id", async (ctx,) => {
      const isHtmx = isHtmxRequest(ctx,);
      const auth = requestAuth(ctx,);
      const result = await serveWorldDetail(
        ctx.params.id,
        database,
        isHtmx,
        auth.userId,
        auth.sessionId,
        ctx.request,
        auth.t,
        auth.userRole,
      );

      return served(result,);
    }, {
      response: { 200: SuccessResponse, 404: t.String(), },
    },)
    .get("/worlds/:id/edit", async (ctx,) => {
      const isHtmx = isHtmxRequest(ctx,);
      const auth = requestAuth(ctx,);
      const result = await serveWorldEdit(
        ctx.params.id,
        database,
        isHtmx,
        auth.userId,
        auth.sessionId,
        ctx.request,
        auth.t,
      );

      return served(result,);
    }, {
      response: { 200: SuccessResponse, 404: t.String(), },
    },)
    // ── Admin view (302 redirect for unauthenticated UX) ─────────
    .guard({ beforeHandle: adminViewGuard, }, (app,) =>
      app.get("/views/admin", (ctx,) => {
        const isHtmx = isHtmxRequest(ctx,);
        const auth = requestAuth(ctx,);
        const result = serveView("admin", isHtmx, auth.userId, auth.sessionId, ctx.request, auth.t,);
        return served(result,);
      }, {
        response: { 200: SuccessResponse, 302: t.Any(), 404: t.String(), },
      },),)
    // ── NSFW moderation (defense-in-depth: admin.system) ─────
    .guard({ beforeHandle: nsfwGuard, }, (app,) =>
      app.get("/views/nsfw-moderation", async (ctx,) => {
        const isHtmx = isHtmxRequest(ctx,);
        const auth = requestAuth(ctx,);
        const query = ctx.query as { userId?: unknown } | undefined;
        const targetUserId = (typeof query?.userId === "string" ? query.userId : undefined) || (auth.userId ?? "");
        const result = await serveNsfwModerationAudit(
          database,
          targetUserId,
          isHtmx,
          auth.userId,
          auth.sessionId,
          ctx.request,
          auth.t,
        );

        return served(result,);
      }, {
        response: { 200: SuccessResponse, 403: ErrorResponse, 404: t.String(), },
      },),)
    // ── View templates (non-admin) ──────────────────────────────
    .get("/views/:name", (ctx,) => {
      const isHtmx = isHtmxRequest(ctx,);
      const name = ctx.params.name;

      // Redirect .html extensions to clean path; non-allowed views to /views/
      const cleanName = name.replace(/\.html?$/i, "",);
      const isHtmlExtension = /\.html?$/i.test(name,);
      if (isHtmlExtension) {
        if (ALLOWED_VIEWS.has(cleanName,)) {
          return new Response(null, { status: 302, headers: { Location: `/views/${cleanName}`, }, },);
        }

        return new Response(null, { status: 302, headers: { Location: "/views/", }, },);
      }

      if (!ALLOWED_VIEWS.has(name,)) {
        return new Response(null, { status: 302, headers: { Location: "/views/", }, },);
      }

      const auth = requestAuth(ctx,);
      const result = serveView(name, isHtmx, auth.userId, auth.sessionId, ctx.request, auth.t,);
      return served(result,);
    }, {
      response: { 200: SuccessResponse, 302: t.Any(), 404: t.String(), },
    },)
    // ── egui WASM host page (standalone document, no view template) ──
    // Static HTML: never 404s, so no ALLOWED_VIEWS entry and no
    // src/views/egui.html — the handler owns the whole document.
    .get("/egui", ({ request, }: { request: Request },) => serveEguiFrontendPage(request,), {
      response: { 200: SuccessResponse, },
    },);
}
