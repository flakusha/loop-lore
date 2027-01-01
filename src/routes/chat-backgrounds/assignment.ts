// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat backgrounds — per-chat assignment sub-plugin (get/set/remove).
 */
import { Elysia, t, } from "elysia";
import { notFound, } from "../../validation/middleware";
import { ErrorResponse, } from "../../validation/schemas";
import { requireChatAccess, } from "../chat-sections/access";
import { jsonResponse, } from "../http-utils";
import { getChatBackground, setChatBackground, } from "./service";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { background: { ...; }; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function assignmentRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chat-backgrounds-assignment", },)
      .get(
        `${prefix}/chats/:id/background`,
        async (ctx,) => {
          const access = await requireChatAccess(ctx, database,);
          if (access instanceof Response) { return access; }
          const { chatId, } = access;

          const background = await getChatBackground(database, chatId,);
          return jsonResponse({ data: background, },);
        },
        {
          params: t.Object({ id: t.String(), },),
          response: {
            200: t.Any(),
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Get chat background",
            description:
              "Return the chat's resolved background (assignment → location → world → global fallback, or null) with resolved_from.",
            tags: ["Chats", "Backgrounds",],
          },
        },
      )
      .post(
        `${prefix}/chats/:id/background`,
        async (ctx,) => {
          const access = await requireChatAccess(ctx, database,);
          if (access instanceof Response) { return access; }
          const { chatId, } = access;

          const { backgroundId, } = ctx.body as { backgroundId: string };
          const background = await database
            .selectFrom("chat_backgrounds",)
            .select("id",)
            .where("id", "=", backgroundId,)
            .executeTakeFirst();

          if (!background) { return notFound("Background not found",); }

          await setChatBackground(database, chatId, backgroundId,);
          const resolved = await getChatBackground(database, chatId,);
          return jsonResponse({ ok: true, data: resolved, },);
        },
        {
          params: t.Object({ id: t.String(), },),
          body: t.Object({ backgroundId: t.String(), },),
          response: {
            200: t.Any(),
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Set chat background",
            description: "Assign a background asset to a chat (overrides fallback resolution).",
            tags: ["Chats", "Backgrounds",],
          },
        },
      )
      .delete(
        `${prefix}/chats/:id/background`,
        async (ctx,) => {
          const access = await requireChatAccess(ctx, database,);
          if (access instanceof Response) { return access; }
          const { chatId, } = access;

          await database.deleteFrom("chat_background_assignments",).where("chat_id", "=", chatId,).execute();
          return jsonResponse({ ok: true, },);
        },
        {
          params: t.Object({ id: t.String(), },),
          response: {
            200: t.Object({ ok: t.Boolean(), },),
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Remove chat background",
            description: "Clear a chat's assigned background (falls back to location/world resolution).",
            tags: ["Chats", "Backgrounds",],
          },
        },
      )
  );
}
