// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Message bulk actions: delete / move-to-section / export-selection.
 * Every id is checked against the same guard the single-message route uses;
 * a batch never widens access. Failures are reported per id, never swallowed.
 */
import { Elysia, t, } from "elysia";
import { checkChatAccess, } from "../../chat/service";
import { notFound, } from "../../validation/middleware";
import { ErrorResponse, } from "../../validation/schemas";
import { collectChatExport, } from "../chat-export/collect";
import { formatJson, formatMarkdown, } from "../chat-export/format";
import { chatAccess, } from "../chat-sections/access";
import { jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { markdownResponse, wantsJson, } from "../http-utils/markdown-negotiation";
import { authorizeMessageDelete, } from "./delete-authorization";
import { log, } from "./helpers";
import { captureVariantPosition, shiftSelectionAfterRemoval, } from "./swipe-selection";
import type { HandlerOpts, } from "./types";

/** Body union of the three bulk endpoints; each handler reads its own fields. */
interface BulkBody {
  ids: string[];
  hard?: boolean;
  sectionId?: string | null;
  format?: "md" | "json";
}

const BulkIds = t.Object({
  ids: t.Array(t.String(), { minItems: 1, maxItems: 200, },),
},);

const BulkDeleteBody = t.Object({
  ids: BulkIds.properties.ids,
  hard: t.Optional(t.Boolean(),),
},);

const BulkSectionBody = t.Object({
  ids: BulkIds.properties.ids,
  sectionId: t.Optional(t.Nullable(t.String(),),),
},);

const BulkExportBody = t.Object({
  ids: BulkIds.properties.ids,
  format: t.Optional(t.Union([t.Literal("md",), t.Literal("json",),],),),
},);

const BulkFailure = t.Object({ id: t.String(), reason: t.String(), },);
const BulkResult = t.Object({
  ok: t.Boolean(),
  succeeded: t.Array(t.String(),),
  failed: t.Array(BulkFailure,),
},);

/**
 * @param opts
 * @param prefix
 * @returns Bulk action sub-plugin.
 */
export function bulkRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;

  return new Elysia({ name: "messages-bulk", },)
    .post(
      `${prefix}/chats/:id/messages/bulk/delete`,
      async (ctx,) => {
        const auth = requestAuth(ctx,);
        const actorId = requireUserId(ctx,);
        if (typeof actorId !== "string") { return actorId; }
        const { id: chatId, } = ctx.params as { id: string };
        const body = ctx.body as BulkBody;
        if (!(await checkChatAccess(database, chatId, actorId, auth.userRole,)).ok) {
          return notFound("Chat not found",);
        }

        const hard = body.hard === true;
        const succeeded: string[] = [];
        const failed: { id: string; reason: string }[] = [];
        for (const id of new Set(body.ids,)) {
          const msgAuth = await authorizeMessageDelete(database, id, actorId, auth.userRole,);
          // Cross-chat ids are rejected even when the caller can reach the
          // other chat — the batch must stay inside the path's chat.
          if (!msgAuth.ok || msgAuth.message.chat_id !== chatId) {
            failed.push({ id, reason: msgAuth.ok ? "not_found" : msgAuth.reason, },);
            continue;
          }

          const removedVariant = await captureVariantPosition(database, id,);

          if (hard) {
            await database.deleteFrom("messages",).where("id", "=", id,).execute();
          } else {
            await database
              .updateTable("messages",)
              .set({ visibility: "hidden_by_user", hidden_by: actorId, },)
              .where("id", "=", id,)
              .execute();
          }

          if (removedVariant) { await shiftSelectionAfterRemoval(database, removedVariant,); }

          succeeded.push(id,);
        }

        log().info("Bulk message delete", { chatId, requested: body.ids.length, succeeded: succeeded.length, },);
        return jsonResponse({ ok: true, succeeded, failed, },);
      },
      {
        params: t.Object({ id: t.String(), },),
        body: BulkDeleteBody,
        response: { 200: BulkResult, 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, },
      },
    )
    .post(
      `${prefix}/chats/:id/messages/bulk/section`,
      async (ctx,) => {
        const auth = requestAuth(ctx,);
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const { id: chatId, } = ctx.params as { id: string };
        const body = ctx.body as BulkBody;
        if (!(await chatAccess(database, chatId, userId, auth.userRole,))) {
          return notFound("Chat not found",);
        }

        const sectionId = body.sectionId ?? null;
        if (sectionId) {
          const section = await database
            .selectFrom("chat_sections",)
            .select("id",)
            .where("id", "=", sectionId,)
            .where("chat_id", "=", chatId,)
            .executeTakeFirst();

          if (!section) { return notFound("Section not found in this chat",); }
        }

        const succeeded: string[] = [];
        const failed: { id: string; reason: string }[] = [];
        const ids = [...new Set(body.ids,),];
        // One membership query for the whole batch; per-id results are read
        // from the returned id set. Same message-in-chat check as the single
        // assign route.
        const found = new Set(
          (
            await database
              .selectFrom("messages",)
              .select("id",)
              .where("id", "in", ids,)
              .where("chat_id", "=", chatId,)
              .execute()
          ).map((row,) => row.id),
        );

        for (const id of ids) {
          if (!found.has(id,)) {
            failed.push({ id, reason: "not_found", },);
            continue;
          }

          succeeded.push(id,);
        }

        if (succeeded.length > 0) {
          await database
            .updateTable("messages",)
            .set({ section_id: sectionId, },)
            .where("id", "in", succeeded,)
            .execute();
        }

        return jsonResponse({ ok: true, succeeded, failed, },);
      },
      {
        params: t.Object({ id: t.String(), },),
        body: BulkSectionBody,
        response: { 200: BulkResult, 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, },
      },
    )
    .post(
      `${prefix}/chats/:id/messages/bulk/export`,
      async (ctx,) => {
        const auth = requestAuth(ctx,);
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const { id: chatId, } = ctx.params as { id: string };
        const body = ctx.body as BulkBody;
        if (!(await checkChatAccess(database, chatId, userId, auth.userRole,)).ok) {
          return notFound("Chat not found",);
        }

        const data = await collectChatExport(database, chatId, config, body.ids,);
        if (!data) { return notFound("Chat not found",); }
        const { chat, messages, } = data;

        // Accept parity: absent body format + explicit JSON selection ⇒ JSON.
        const isJson = body.format === "json" || (body.format === undefined && wantsJson(ctx.request,));
        const safeName = chat.name.replaceAll(/[^a-z0-9]/gi, "_",);
        if (isJson) {
          return new Response(formatJson(chat, messages,), {
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Content-Disposition": `attachment; filename="${safeName}-selection.json"`,
            },
          },);
        }

        return markdownResponse(formatMarkdown(chat, messages,), { filename: `${safeName}-selection.md`, },);
      },
      {
        params: t.Object({ id: t.String(), },),
        body: BulkExportBody,
        response: { 200: t.Any(), 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, },
      },
    );
}
