// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GM Notes — whitenotes CRUD.
 *
 * The list/create/delete shape is shared with shadow notes in `./shared`;
 * this file supplies the whitenotes configuration.
 */
import { registerContentVersion, } from "../../db/content-version";
import { notFoundResponse as notFound, } from "../http-utils";
import { WhiteneoteBody, } from "./schemas";
import { type GmNoteBuildArgs, gmNoteRoutes, } from "./shared";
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
 * Whitenote routes: shared CRUD from `./shared` with the whitenotes
 * configuration.
 * @param opts - route options (database handle)
 * @param prefix - route prefix
 * @returns the mounted plugin
 */
export function whitenoteRoutes(opts: HandlerOpts, prefix = "/api",) {
  return gmNoteRoutes({
    config: {
      pluginName: "gm-notes-whitenotes",
      segment: "whitenotes",
      table: "whitenotes",
      bodySchema: WhiteneoteBody,
      notFoundMessage: "Whiteneote not found",
      orderColumns: ["priority", "created_at",],
      buildRow: async (
        { database, body, chatId: id, noteId, now, }: GmNoteBuildArgs<typeof WhiteneoteBody.static>,
      ) => {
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

        return {
          id: noteId,
          chat_id: id,
          type: body.type as never,
          content: body.content,
          priority: body.priority ?? 5,
          scope: (body.scope) ?? "scene",
          expires_at: body.expiresAt ?? null,
          created_at: now,
          message_id: body.messageId ?? null,
        };
      },
    },
    opts,
    prefix,
  },);
}
