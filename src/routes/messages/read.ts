// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 276

import { Elysia, t, } from "elysia";
import { getMessageWithAccess, } from "../../chat/service";
import {
  ChatIdParams,
  ErrorResponse,
  MessageIdParams,
  MessageListItemSchema,
  MessagesQuery,
  MessageVariantItemSchema,
  MessageVariantQuery,
} from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import {
  enrichAttachments,
  isServiceError,
  parseToolCalls,
  parseToolResultMeta,
  serviceErrorToResponse,
} from "./helpers";
import { listChatMessagesPage, } from "./list-page";
import type { MessageListQuery, } from "./list-page";
import { resolveMessageContentForRender, } from "./render-message-content";
import type { HandlerOpts, } from "./types";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { messages: { ...; }; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
const MessageVariantPatchBody = t.Object({ variantIndex: t.Integer({ minimum: 0, },), },);

export function readRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;
  // BUG-regex-transform-runs-at-store-time-not-render-time: transforms
  // run on every render. Pulled out of opts.config once so the list
  // endpoints share the same array reference and avoid per-call array
  // re-traversal. `config.generation` is optional in test stubs.
  const regexTransforms = config.generation?.regexTransforms ?? [];

  return new Elysia({ name: "messages-read", },)
    .get(
      `${prefix}/chats/:id/messages`,
      async (ctx,) => {
        // Guest-open read: public chats admit the synthetic guest tier.
        const auth = requestAuth(ctx,);
        const { id: chatId, } = ctx.params as { id: string };

        return listChatMessagesPage({
          database,
          config,
          userId: auth.userId,
          userRole: auth.userRole,
          chatId,
          query: ctx.query as MessageListQuery,
          request: ctx.request as Request,
          translator: auth.t as ((key: string,) => string) | undefined,
          regexTransforms,
        },);
      },
      {
        params: ChatIdParams,
        query: MessagesQuery,
        response: {
          200: t.Object({
            data: t.Array(MessageListItemSchema,),
            total: t.Number(),
            page: t.Number(),
            pageSize: t.Number(),
          },),
          401: ErrorResponse,
        },
        detail: {
          summary: "List messages",
          description: "List messages in a chat. Supports pagination and parent filtering for branching.",
          tags: ["Messages",],
        },
      },
    )
    .get(
      `${prefix}/messages/:id`,
      async (ctx,) => {
        // Guest-open read (single message; public-chat branch inside).
        const auth = requestAuth(ctx,);
        const id = (ctx.params as { id: string }).id;

        const msgResult = await getMessageWithAccess(
          database,
          id,
          auth.userId,
          auth.userRole,
        );

        if (isServiceError(msgResult,)) { return serviceErrorToResponse(msgResult,); }
        const message = msgResult;

        const attachments = await enrichAttachments(database, message.attachments as string | null,);
        const toolCalls = parseToolCalls(message.tool_calls as string | null,);
        const singleRow = message as { content_type?: string; metadata?: string | null };
        const toolMeta = singleRow.content_type === "tool_result"
          ? parseToolResultMeta(singleRow.metadata ?? null,)
          : null;

        let content: string;
        try {
          // BUG-regex-transform-runs-at-store-time-not-render-time: render-time transforms.
          content = await resolveMessageContentForRender(database, message as any, regexTransforms,);
        } catch {
          content = "[Encrypted — unable to decrypt]";
        }

        return jsonResponse({
          ...message,
          content,
          attachments,
          tool_calls: toolCalls,
          tool_name: toolMeta?.toolName ?? null,
          tool_error: toolMeta?.toolError ?? false,
        },);
      },
      { params: MessageIdParams, response: { 200: MessageListItemSchema, 401: ErrorResponse, 404: ErrorResponse, }, },
    )
    .get(
      `${prefix}/messages/:id/variants`,
      async (ctx,) => {
        // Guest-open read (variants resolve through the same public branch).
        const auth = requestAuth(ctx,);
        const id = (ctx.params as { id: string }).id;

        const msgResult = await getMessageWithAccess(
          database,
          id,
          auth.userId,
          auth.userRole,
        );

        if (isServiceError(msgResult,)) { return serviceErrorToResponse(msgResult,); }
        const message = msgResult;
        const parentId = message.parent_id as string | null;

        // BUG-get-messages-id-variants-toctou: re-authorize the parent's
        // CURRENT chat_id. Between the initial auth above and this lookup
        // the parent may have been moved to a chat the caller cannot read;
        // gating variants on the stale chat_id leaked the variant body.
        if (parentId) {
          const recheck = await getMessageWithAccess(
            database,
            parentId,
            auth.userId,
            auth.userRole,
          );

          if (isServiceError(recheck,)) {
            return serviceErrorToResponse(recheck,);
          }
        }

        if (!parentId) { return jsonResponse([],); }

        // Variants are identified by parent_id alone — they live alongside
        // their parent, so chat_id filtering is redundant once the parent
        // itself has been re-authorized above.
        const variants = await database
          .selectFrom("messages",)
          .selectAll()
          .where("parent_id", "=", parentId,)
          // BUG-moderator-hidden-message: hidden siblings are not public.
          .where("visibility", "=", "visible",)
          .orderBy("swipe_index", "asc",)
          .orderBy("created_at", "asc",)
          .execute();

        const variantPromises: Promise<Record<string, unknown>>[] = [];
        for (const v of variants) {
          variantPromises.push(
            (async (): Promise<Record<string, unknown>> => {
              try {
                // BUG-regex-transform-runs-at-store-time-not-render-time: render-time transforms.
                const c = await resolveMessageContentForRender(database, v, regexTransforms,);
                return { ...v, content: c, };
              } catch {
                return { ...v, content: "[Encrypted — unable to decrypt]", };
              }
            })(),
          );
        }

        const variantResults = await Promise.allSettled(variantPromises,);
        const enriched: Record<string, unknown>[] = [];
        for (const r of variantResults) {
          if (r.status === "fulfilled") { enriched.push(r.value,); }
        }

        return jsonResponse(enriched,);
      },
      {
        params: MessageIdParams,
        response: { 200: t.Array(MessageVariantItemSchema,), 401: ErrorResponse, 404: ErrorResponse, },
      },
    )
    // Selecting a variant by index (stateless readback by index; the
    // persisting write is the PATCH below, migration 061).
    .get(
      `${prefix}/messages/:id/variant`,
      async (ctx,) => {
        // Guest-open read (single-variant select; same public branch).
        const auth = requestAuth(ctx,);
        const id = (ctx.params as { id: string }).id;
        const { variantIndex, } = ctx.query as typeof MessageVariantQuery.static;

        const msgResult = await getMessageWithAccess(
          database,
          id,
          auth.userId,
          auth.userRole,
        );

        if (isServiceError(msgResult,)) { return serviceErrorToResponse(msgResult,); }
        const message = msgResult;
        const parentId = message.parent_id as string | null;

        // BUG-get-messages-id-variants-toctou: re-authorize the parent's
        // CURRENT chat_id (same guard as the /variants list endpoint above).
        if (parentId) {
          const recheck = await getMessageWithAccess(database, parentId, auth.userId, auth.userRole,);
          if (isServiceError(recheck,)) { return serviceErrorToResponse(recheck,); }
        }

        const variants = await database
          .selectFrom("messages",)
          .selectAll()
          .where("parent_id", "=", message.parent_id as string,)
          .where("chat_id", "=", message.chat_id as string,)
          // BUG-moderator-hidden-message: hidden siblings are not selectable.
          .where("visibility", "=", "visible",)
          .orderBy("swipe_index", "asc",)
          .orderBy("created_at", "asc",)
          .execute();

        const selected = variants[variantIndex];
        if (!selected) {
          return jsonError({
            message: auth.t?.("messages.invalidVariantIndex",) ?? "Invalid variant index",
            status: HttpStatus.BadRequest,
          },);
        }

        return jsonResponse(selected,);
      },
      {
        params: MessageIdParams,
        query: MessageVariantQuery,
        response: { 200: MessageVariantItemSchema, 400: ErrorResponse, 401: ErrorResponse, 404: ErrorResponse, },
      },
    )
    .patch(
      `${prefix}/messages/:id/variant`,
      async (ctx,) => {
        const auth = requestAuth(ctx,);
        const id = (ctx.params as { id: string }).id;
        const { variantIndex, } = ctx.body as typeof MessageVariantPatchBody.static;

        const msgResult = await getMessageWithAccess(
          database,
          id,
          auth.userId,
          auth.userRole,
        );

        if (isServiceError(msgResult,)) { return serviceErrorToResponse(msgResult,); }
        const message = msgResult;
        const parentId = message.parent_id as string | null;

        // Same TOCTOU re-auth as the GET selector: gate on the parent's
        // CURRENT chat, never a client-supplied chat id.
        let parentChatId = message.chat_id as string;
        if (parentId) {
          const recheck = await getMessageWithAccess(database, parentId, auth.userId, auth.userRole,);
          if (isServiceError(recheck,)) { return serviceErrorToResponse(recheck,); }
          parentChatId = recheck.chat_id as string;
        }

        const variants = await database
          .selectFrom("messages",)
          .selectAll()
          .where("parent_id", "=", message.parent_id as string,)
          .where("chat_id", "=", message.chat_id as string,)
          .where("visibility", "=", "visible",)
          .orderBy("swipe_index", "asc",)
          .orderBy("created_at", "asc",)
          .execute();

        const selected = variants[variantIndex];
        if (!selected || !parentId) {
          return jsonError({
            message: auth.t?.("messages.invalidVariantIndex",) ?? "Invalid variant index",
            status: HttpStatus.BadRequest,
          },);
        }

        await database
          .updateTable("messages",)
          .set({ selected_swipe_index: variantIndex, },)
          .where("id", "=", parentId,)
          .where("chat_id", "=", parentChatId,)
          .execute();

        return jsonResponse(selected,);
      },
      {
        params: MessageIdParams,
        body: MessageVariantPatchBody,
        response: { 200: MessageVariantItemSchema, 400: ErrorResponse, 401: ErrorResponse, 404: ErrorResponse, },
      },
    );
}
