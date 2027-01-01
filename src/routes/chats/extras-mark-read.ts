// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Mark-read route for a chat, moved verbatim out of `extras.ts` for the
 * file-size gate.
 */

import { Elysia, t, } from "elysia";
import {
  ChatIdParams,
  ChatMarkReadBody,
  ErrorResponse,
} from "../../validation/schemas";
import {
  forbiddenResponse as forbidden,
  jsonResponse,
  notFoundResponse as notFound,
  requireUserId,
} from "../http-utils";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns the Elysia plugin exposing the mark-read route
 */
export function extrasMarkReadRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chats-extras-mark-read", },)
      .put(
        `${prefix}/chats/:id/mark-read`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const id = (ctx.params as { id: string }).id;
          const body = ctx.body as typeof ChatMarkReadBody.static;

          const participant = await database
            .selectFrom("chat_participants",)
            .select(["chat_id",],)
            .where("chat_id", "=", id,)
            .where("actor_id", "=", userId,)
            .executeTakeFirst();

          if (!participant) { return forbidden("Not a participant of this chat",); }

          const message = await database
            .selectFrom("messages",)
            .select(["id", "created_at",],)
            .where("id", "=", body.messageId,)
            .where("chat_id", "=", id,)
            .executeTakeFirst();

          if (!message) { return notFound("Message not found in this chat",); }

          // O(1) counter reset: last_read_created_at is the denormalized
          // read watermark the unread triggers compare against; the trigger
          // arms on messages keep incrementing only participants whose
          // watermark is older, so zeroing here plus the watermark is the
          // whole reset (migration 122).
          await database
            .updateTable("chat_participants",)
            .set({
              last_read_message_id: body.messageId,
              last_read_created_at: message.created_at,
              unread_count: 0,
            },)
            .where("chat_id", "=", id,)
            .where("actor_id", "=", userId,)
            .execute();

          return jsonResponse({ ok: true, },);
        },
        {
          body: ChatMarkReadBody,
          params: ChatIdParams,
          response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, },
        },
      )
  );
}
