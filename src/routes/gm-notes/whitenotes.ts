// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GM Notes — whitenotes CRUD.
 */
import { Elysia, } from "elysia";
import { checkChatSettingsAccess, } from "../../chat/service";
import { registerContentVersion, } from "../../db/content-version";
import { uid, } from "../../utils";
import {
  ChatIdParams,
  PaginationQuery,
} from "../../validation/schemas";
import {
  forbiddenResponse as forbidden,
  jsonCreated,
  jsonNoContent,
  jsonResponse,
  notFoundResponse as notFound,
  requireUserId,
} from "../http-utils";
import { NoteIdParams, WhiteneoteBody, } from "./schemas";
import type { HandlerOpts, } from "./types";

// Base `content_version` 0 projection for `whitenotes` (columns added by
// migration 034). GM-authored content, so integrity tracking matters.
registerContentVersion("whitenotes", 0, [
  "chat_id",
  "type",
  "content",
  "priority",
  "scope",
],);

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { whitenotes: { ...; }; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function whitenoteRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "gm-notes-whitenotes", },)
      .get(
        `${prefix}/chats/:id/whitenotes`,
        async (ctx: any,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = ctx.userRole as string | null;
          const id = (ctx.params as { id: string }).id;

          const access = await checkChatSettingsAccess(database, id, userId, userRole,);
          if (!access.ok) { return forbidden(); }

          const page = Math.max(1, Math.floor((ctx.query.page as number) ?? 1,),);
          const pageSize = Math.min(Math.max(1, Math.floor((ctx.query.pageSize as number) ?? 50,),), 200,);
          const offset = (page - 1) * pageSize;

          // selectAll() required — see shadow-notes GET note above.
          const items = await database
            .selectFrom("whitenotes",)
            .selectAll()
            .where("chat_id", "=", id,)
            .orderBy("priority", "desc",)
            .orderBy("created_at", "desc",)
            .limit(pageSize,)
            .offset(offset,)
            .execute();

          const countResult = await database
            .selectFrom("whitenotes",)
            .select(database.fn.countAll<number>().as("total",),)
            .where("chat_id", "=", id,)
            .executeTakeFirst();

          const total = countResult?.total ?? 0;
          return jsonResponse({ items, total, page, pageSize, },);
        },
        { params: ChatIdParams, query: PaginationQuery, },
      )
      .post(
        `${prefix}/chats/:id/whitenotes`,
        async (ctx: any,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = ctx.userRole as string | null;
          const id = (ctx.params as { id: string }).id;

          const access = await checkChatSettingsAccess(database, id, userId, userRole,);
          if (!access.ok) { return forbidden(); }

          const body = ctx.body as typeof WhiteneoteBody.static;
          const noteId = uid();
          const now = new Date().toISOString();

          // Optional message anchor: reject dangling or cross-chat
          // references here so the caller gets a 404 instead of an opaque
          // FK violation (the FK is enforced — PRAGMA foreign_keys = ON)
          // or a note anchored outside its own chat.
          if (body.messageId) {
            const message = await database
              .selectFrom("messages",)
              .select("id",)
              .where("id", "=", body.messageId,)
              .where("chat_id", "=", id,)
              .executeTakeFirst();

            if (!message) { return notFound("Message not found",); }
          }

          await database
            .insertInto("whitenotes",)
            .values({
              id: noteId,
              chat_id: id,
              type: body.type as never,
              content: body.content,
              priority: body.priority ?? 5,
              scope: (body.scope) ?? "scene",
              expires_at: body.expiresAt ?? null,
              created_at: now,
              message_id: body.messageId ?? null,
            },)
            .execute();

          return jsonCreated({ id: noteId, },);
        },
        { params: ChatIdParams, body: WhiteneoteBody, },
      )
      .delete(
        `${prefix}/chats/:id/whitenotes/:noteId`,
        async (ctx: any,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = ctx.userRole as string | null;
          const { id, noteId, } = ctx.params as { id: string; noteId: string };

          const access = await checkChatSettingsAccess(database, id, userId, userRole,);
          if (!access.ok) { return forbidden(); }

          const result = await database
            .deleteFrom("whitenotes",)
            .where("id", "=", noteId,)
            .where("chat_id", "=", id,)
            .executeTakeFirst();

          if (Number(result?.numDeletedRows ?? 0,) === 0) {
            return notFound("Whiteneote not found",);
          }

          return jsonNoContent();
        },
        { params: NoteIdParams, },
      )
  );
}
