// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { checkChatAccess, } from "../../chat/service";
import { MessageRole, MessageStatus, MessageVisibility, } from "../../db/enums";
import { isRecord, safeJsonParse, } from "../../utils";
import { notFound, } from "../../validation/middleware";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { requireUserId, } from "../http-utils";
import { resolveMessageContentForRender, } from "../messages/render-message-content";
import { formatHtml, formatJson, formatJsonl, formatMarkdown, formatPlainText, } from "./format";
import type { ExportedAttachment, HandlerOpts, MessageData, } from "./types";

/**
 * Parse a stored `messages.attachments` JSON payload, keeping only entries
 * that carry an asset id. Invalid or empty payloads yield an empty list.
 * @param raw - stored JSON string
 * @returns attachment metadata in stored order
 */
function parseStoredAttachments(raw: string | null,): ExportedAttachment[] {
  if (!raw) { return []; }
  const parsed = safeJsonParse<unknown>(raw,);
  if (!parsed.ok || !Array.isArray(parsed.value,)) { return []; }
  const out: ExportedAttachment[] = [];
  for (const entry of parsed.value) {
    if (!isRecord(entry,) || typeof entry.assetId !== "string" || entry.assetId === "") { continue; }
    out.push({
      assetId: entry.assetId,
      ...(typeof entry.order === "number" && Number.isFinite(entry.order,) ? { order: entry.order, } : {}),
      ...(typeof entry.caption === "string" ? { caption: entry.caption, } : {}),
      ...(typeof entry.label === "string" ? { label: entry.label, } : {}),
    },);
  }

  return out;
}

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
    async (ctx: any,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const userRole = ctx.userRole as string | null;

      const chatId = ctx.params.id as string;
      const format = (ctx.query.format as string) ?? "markdown";

      // Verify chat exists and user has access (owner/admin/solo/participant)
      const access = await checkChatAccess(database, chatId, userId, userRole,);
      if (!access.ok) { return notFound("Chat not found",); }

      const chat = await database
        .selectFrom("chats",)
        .select(["id", "name", "type", "mode", "created_at", "author_note",],)
        .where("id", "=", chatId,)
        .executeTakeFirst();

      if (!chat) { return notFound("Chat not found",); }

      // Fetch all confirmed, visible messages
      const rows = await database
        .selectFrom("messages",)
        .innerJoin("actors", "actors.id", "messages.actor_id",)
        .select([
          "messages.id",
          "messages.chat_id",
          "messages.content",
          "messages.content_encoding",
          "messages.key_id",
          "messages.role",
          "messages.created_at",
          "messages.model_id",
          "messages.token_count_total",
          "messages.attachments",
          "actors.display_name",
        ],)
        .where("messages.chat_id", "=", chatId,)
        .where("messages.status", "=", MessageStatus.Confirmed,)
        .where("messages.visibility", "=", MessageVisibility.Visible,)
        .where("messages.role", "in", [MessageRole.User, MessageRole.Assistant, MessageRole.Character,],)
        .orderBy("messages.created_at", "asc",)
        .execute();

      // Resolve message bodies to plaintext via the shared helper so exports
      // carry decoded text — never raw ciphertext (data leak) nor base64 gzip
      // (which would be opaque to importers and silently inflate file sizes).
      // BUG-regex-transform-runs-at-store-time-not-render-time: mirror the
      // render-time transform pipeline so an exported file matches what
      // the user sees in the UI for the current config.
      const regexTransforms = config?.generation?.regexTransforms ?? [];
      const messages: MessageData[] = [];
      for (const row of rows) {
        let content: string;
        try {
          content = await resolveMessageContentForRender(database, row, regexTransforms,);
        } catch {
          content = "[Encrypted — unable to decrypt]";
        }

        messages.push({
          id: row.id,
          content,
          role: row.role,
          created_at: row.created_at,
          display_name: row.display_name,
          model_id: row.model_id,
          token_count_total: row.token_count_total,
          attachments: parseStoredAttachments(row.attachments,),
        },);
      }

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
        200: SuccessResponse,
        401: ErrorResponse,
        404: ErrorResponse,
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
