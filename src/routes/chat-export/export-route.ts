// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { checkChatAccess, } from "../../chat/service";
import { notFound, } from "../../validation/middleware";
import { ErrorResponse, } from "../../validation/schemas";
import { requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { wantsHtml, wantsJson, } from "../http-utils/markdown-negotiation";
import { collectChatExport, } from "./collect";
import { formatHtml, formatJson, formatJsonl, formatMarkdown, formatPlainText, } from "./format";
import type { HandlerOpts, } from "./types";

/**
 * @param root0
 * @param root0.database
 * @param root0.config
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { export: { ...; }; }; }; }; }, { ...; }, { ...; }>}
 */
export function exportChatRoute({ database, config, }: HandlerOpts, prefix = "/api",) {
  return new Elysia().get(
    `${prefix}/chats/:id/export`,
    async (ctx,) => {
      const auth = requestAuth(ctx,);
      const userId = requireUserId(auth,);
      if (typeof userId !== "string") { return userId; }
      const userRole = auth.userRole;

      const chatId = ctx.params.id;
      const query = ctx.query as { format?: string } | undefined;
      // Accept parity: no ?format= + explicit JSON selection ⇒ JSON;
      // markdown stays default for wildcard/no Accept (curl-safe).
      const format = query?.format ??
        (wantsHtml(ctx.request,) ? "html" : wantsJson(ctx.request,) ? "json" : "markdown");

      // Verify chat exists and user has access (owner/admin/solo/participant)
      const access = await checkChatAccess(database, chatId, userId, userRole,);
      if (!access.ok) { return notFound("Chat not found",); }

      const data = await collectChatExport(database, chatId, config,);
      if (!data) { return notFound("Chat not found",); }
      const { chat, messages, } = data;

      const safeName = chat.name.replaceAll(/[^a-z0-9]/gi, "_",);

      switch (format) {
        case "json": {
          return new Response(formatJson(chat, messages,), {
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Content-Disposition": `attachment; filename="${safeName}.json"`,
            },
          },);
        }

        case "jsonl": {
          return new Response(formatJsonl(messages,), {
            headers: {
              "Content-Type": "application/x-ndjson; charset=utf-8",
              "Content-Disposition": `attachment; filename="${safeName}.jsonl"`,
            },
          },);
        }

        case "html": {
          return new Response(formatHtml(chat, messages,), {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              Vary: "Accept",
              "Content-Disposition": `attachment; filename="${safeName}.html"`,
            },
          },);
        }

        case "text": {
          return new Response(formatPlainText(chat, messages,), {
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Content-Disposition": `attachment; filename="${safeName}.txt"`,
            },
          },);
        }

        case "markdown":
        default: {
          return new Response(formatMarkdown(chat, messages,), {
            headers: {
              "Content-Type": "text/markdown; charset=utf-8",
              "Content-Disposition": `attachment; filename="${safeName}.md"`,
            },
          },);
        }
      }
    },
    {
      params: t.Object({ id: t.String(), },),
      query: t.Optional(
        t.Object({
          format: t.Optional(t.String(),),
        },),
      ),
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Export chat in requested format",
        description:
          "Export a chat's messages as Markdown, JSON, JSONL, HTML, or plain text. Supports only confirmed, visible messages, accessible to the chat owner, participants, admin, and solo user.",
        tags: ["Chats", "Export",],
      },
    },
  );
}
