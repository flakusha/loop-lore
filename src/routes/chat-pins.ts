// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/chat-pins.ts
//
// Pin/unpin messages in a chat.
// Pins are stored in the `chat_pins` table and displayed in a pinned bar.
import { Elysia, t, } from "elysia";
import { checkChatAccess, isChatOwner, } from "../chat/service";
import { getChildLogger, } from "../logger";
import { can, } from "../users/permissions";
import { uid, } from "../utils";
import { notFound, } from "../validation/middleware";
import { ErrorResponse, SuccessResponse, } from "../validation/schemas";

import { checkChatMembership, } from "./chat-membership-guard";
import { forbiddenResponse, requireUserId, } from "./http-utils";
import { requestAuth, } from "./http-utils/handler-context";
import type { HandlerOpts, } from "./http-utils/handler-context";
import { resolveMessageAccess, } from "./message-seen-helpers";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { pins: { ...; }; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function chatPinRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chat-pins", },)
      // List pinned messages for a chat
      .get(
        `${prefix}/chats/:id/pins`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const chatId = ctx.params.id as string;

          const access = await checkChatAccess(database, chatId, userId, requestAuth(ctx,).userRole,);
          if (!access.ok) { return notFound("Chat not found",); }

          const pins = await database
            .selectFrom("chat_pins",)
            .innerJoin("messages", "messages.id", "chat_pins.message_id",)
            .innerJoin("actors", "actors.id", "messages.actor_id",)
            .select([
              "chat_pins.id",
              "chat_pins.message_id",
              "chat_pins.pinned_by",
              "chat_pins.pinned_at",
              "messages.content",
              "messages.role",
              "actors.display_name",
            ],)
            .where("chat_pins.chat_id", "=", chatId,)
            // Defence in depth: only surface content of messages that live in
            // the listed chat, never a message id pinned from another chat.
            .where("messages.chat_id", "=", chatId,)
            .orderBy("chat_pins.pinned_at", "asc",)
            .execute();

          return Response.json({ data: pins, },);
        },
        {
          params: t.Object({ id: t.String(), },),
          response: {
            200: SuccessResponse,
            401: ErrorResponse,
            404: ErrorResponse,
          },
          detail: {
            summary: "List pinned messages in a chat",
            description: "Returns all pinned messages for a chat, ordered by pin date.",
            tags: ["Chats", "Pins",],
          },
        },
      )
      // Pin a message
      .post(
        `${prefix}/chats/:id/pins`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const chatId = ctx.params.id as string;

          // Only chat participants (or owner/admin) can pin
          const access = await checkChatAccess(database, chatId, userId, requestAuth(ctx,).userRole,);
          if (!access.ok) { return notFound("Chat not found",); }

          const membership = await checkChatMembership(database, chatId, userId, requestAuth(ctx,).userRole,);
          if (!membership.ok) { return notFound("Chat not found",); }

          const { messageId, } = ctx.body as { messageId: string };

          // The message must belong to this chat and be visible to the caller.
          // Without this check any message id could be pinned into the caller's
          // chat and its content read back through GET /pins.
          const messageChatId = await resolveMessageAccess(
            database,
            messageId,
            userId,
            requestAuth(ctx,).userRole,
          );

          if (typeof messageChatId !== "string") {
            getChildLogger("chat-pins",)?.warn("pin rejected: message not accessible", {
              chatId,
              messageId,
            },);

            return forbiddenResponse("Message does not belong to this chat",);
          }

          if (messageChatId !== chatId) {
            getChildLogger("chat-pins",)?.warn("pin rejected: message belongs to another chat", {
              chatId,
              messageId,
              messageChatId,
            },);

            return forbiddenResponse("Message does not belong to this chat",);
          }

          // Check if already pinned
          const existing = await database
            .selectFrom("chat_pins",)
            .select("id",)
            .where("chat_id", "=", chatId,)
            .where("message_id", "=", messageId,)
            .executeTakeFirst();

          if (existing) {
            return Response.json({ ok: true, id: existing.id, already: true, },);
          }

          const id = uid();
          await database
            .insertInto("chat_pins",)
            .values({
              id,
              chat_id: chatId,
              message_id: messageId,
              pinned_by: userId,
            },)
            .execute();

          return Response.json({ ok: true, id, },);
        },
        {
          params: t.Object({ id: t.String(), },),
          body: t.Object({ messageId: t.String(), },),
          response: {
            200: t.Object({
              ok: t.Boolean(),
              id: t.String(),
              already: t.Optional(t.Boolean(),),
            },),
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Pin a message in a chat",
            description: "Pins a message to the chat. Requires chat ownership, admin role, or participant status.",
            tags: ["Chats", "Pins",],
          },
        },
      )
      // Unpin a message
      .delete(
        `${prefix}/chats/:id/pins/:pinId`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const chatId = ctx.params.id as string;
          const pinId = ctx.params.pinId as string;

          const access = await checkChatAccess(database, chatId, userId, requestAuth(ctx,).userRole,);
          if (!access.ok) { return notFound("Chat not found",); }

          // Only pinner, chat owner, or admin can unpin. The pin is scoped to
          // this chat so a pinId from another chat can never be unpinned here.
          const pin = await database
            .selectFrom("chat_pins",)
            .select(["pinned_by", "chat_id",],)
            .where("id", "=", pinId,)
            .where("chat_id", "=", chatId,)
            .executeTakeFirst();

          if (!pin) { return notFound("Pin not found",); }

          // The owner/admin check is evaluated against the pin's own chat.
          const isPinner = pin.pinned_by === userId;
          const isOwner = await isChatOwner(database, pin.chat_id, userId,);
          const isAdmin = can(requestAuth(ctx,).userRole, "admin.chat",);

          if (!isPinner && !isOwner && !isAdmin) {
            return forbiddenResponse("Not authorized to unpin",);
          }

          const deleted = await database
            .deleteFrom("chat_pins",)
            .where("id", "=", pinId,)
            .where("chat_id", "=", chatId,)
            .executeTakeFirst();

          if (!deleted || deleted.numDeletedRows === 0n) { return notFound("Pin not found",); }
          return Response.json({ ok: true, },);
        },
        {
          params: t.Object({ id: t.String(), pinId: t.String(), },),
          response: {
            200: t.Object({ ok: t.Boolean(), },),
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Unpin a message from a chat",
            description: "Removes a pin from a message. Requires pin ownership, chat ownership, or admin role.",
            tags: ["Chats", "Pins",],
          },
        },
      )
  );
}
