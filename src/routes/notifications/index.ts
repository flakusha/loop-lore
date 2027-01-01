// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/notifications/
//
// Notification REST + SSE routes. Mirrors the activity endpoints
// (src/routes/activity.ts, activity-stream.ts) for consistency: a polling
// list plus an SSE stream that pushes when the unread snapshot changes.
//
// Barrel facade — registration point/name (`notifications`) preserved so the
// `elysia-app.ts` wiring is unchanged.
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { NotificationService, } from "../../notifications/service";
import { ErrorResponse, Id, NotificationPreferencesBody, } from "../../validation/schemas";
import { jsonResponse, notFoundResponse, withUserAuth, } from "../http-utils";
import { NotificationStreamer, } from "./stream";

export { NotificationStreamer, } from "./stream";

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { notifications: { ...; }; }; } & ... 6 more ... & { ...; }, { ...; }, { ...; }>}
 */
export function notificationsRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  const idParams = t.Object({ id: Id, },);
  // Mark-read is the only supported transition; `read: false` (unmark) has no
  // service path, so the schema rejects it instead of silently no-opping.
  const markReadBody = t.Object({ read: t.Literal(true,), },);
  return new Elysia({ name: "notifications", },)
    .get(`${prefix}/notifications`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const unreadOnly = ctx.query?.unread === "true";
        const items = (await new NotificationService(database,).list(userId, unreadOnly,)).map((item,) => ({
          ...item,
          read: item.read === "read" ? 1 : 0,
        }));

        return jsonResponse({ items, },);
      },), {
      response: {
        200: t.Object({
          items: t.Array(t.Object({
            id: t.String(),
            userId: t.String(),
            type: t.String(),
            title: t.String(),
            body: t.Nullable(t.String(),),
            link: t.Nullable(t.String(),),
            read: t.Union([t.Literal(0,), t.Literal(1,),],),
            data: t.Nullable(t.String(),),
            createdAt: t.String(),
          },),),
        },),
        401: ErrorResponse,
      },
      detail: {
        summary: "List notifications",
        description: "List notifications for the current user. Optionally filter to unread only.",
        tags: ["Notifications",],
      },
    },)
    .get(`${prefix}/notifications/unread-count`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const count = await new NotificationService(database,).getUnreadCount(userId,);
        return jsonResponse({ count, },);
      },), {
      response: {
        200: t.Object({ count: t.Number(), },),
        401: ErrorResponse,
      },
      detail: {
        summary: "Get unread count",
        description: "Get the count of unread notifications for the current user.",
        tags: ["Notifications",],
      },
    },)
    .patch(
      `${prefix}/notifications/:id`,
      (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          // One ownership-scoped write, so a missing or foreign id affects no
          // row and answers 404 instead of a fake success.
          const updated = await new NotificationService(database,).markRead(ctx.params.id, userId,);
          if (!updated) { return notFoundResponse("Notification not found",); }
          return jsonResponse({ ok: true, },);
        },),
      {
        params: idParams,
        body: markReadBody,
        response: {
          200: t.Object({ ok: t.Boolean(), },),
          401: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Mark notification read",
          description: "Mark a single notification as read.",
          tags: ["Notifications",],
        },
      },
    )
    .patch(`${prefix}/notifications/read-all`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        await new NotificationService(database,).markAllRead(userId,);
        return jsonResponse({ ok: true, },);
      },), {
      response: {
        200: t.Object({ ok: t.Boolean(), },),
        401: ErrorResponse,
      },
      detail: {
        summary: "Mark all notifications read",
        description: "Mark all notifications as read for the current user.",
        tags: ["Notifications",],
      },
    },)
    .delete(`${prefix}/notifications/:id`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const deleted = await new NotificationService(database,).delete(ctx.params.id, userId,);
        if (!deleted) { return notFoundResponse("Notification not found",); }
        return jsonResponse({ ok: true, },);
      },), {
      params: t.Object({ id: Id, },),
      response: {
        200: t.Object({ ok: t.Boolean(), },),
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Delete notification",
        description: "Delete a notification by ID.",
        tags: ["Notifications",],
      },
    },)
    .get(`${prefix}/notifications/preferences`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const prefs = await new NotificationService(database,).getPrefs(userId,);
        return jsonResponse(prefs,);
      },), {
      response: {
        200: t.Object({ enabled: t.Record(t.String(), t.Boolean(),), mutedWorlds: t.Array(t.String(),), },),
        401: ErrorResponse,
      },
      detail: {
        summary: "Get notification preferences",
        description: "Get the current user's notification preferences.",
        tags: ["Notifications",],
      },
    },)
    .patch(
      `${prefix}/notifications/preferences`,
      (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const prefs = await new NotificationService(database,).setPrefs(userId, {
            enabled: ctx.body.enabled,
            mutedWorlds: ctx.body.mutedWorlds,
          },);

          return jsonResponse(prefs,);
        },),
      {
        body: NotificationPreferencesBody,
        response: {
          200: t.Object({ enabled: t.Record(t.String(), t.Boolean(),), mutedWorlds: t.Array(t.String(),), },),
          401: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Update notification preferences",
          description: "Update notification preferences (enabled channels, muted worlds).",
          tags: ["Notifications",],
        },
      },
    )
    .get(`${prefix}/notifications/stream`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        return new NotificationStreamer(database, userId,).open();
      },), {
      response: {
        200: t.Any(),
        401: ErrorResponse,
      },
      detail: {
        summary: "Notification SSE stream",
        description: "Server-Sent Events stream that pushes notification updates in real-time.",
        tags: ["Notifications",],
      },
    },);
}
