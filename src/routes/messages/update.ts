// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { deleteMessageTranslations, } from "../../chat/message-translations";
import { checkChatAccess, getMessageWithAccess, } from "../../chat/service";
import {
  assertChatKeyAvailable,
  encryptMessageContent,
  getSmk,
  isEncryptedPayload,
  isEncryptionEnabled,
  validateClientEncryptedPayload,
} from "../../crypto";
import type { ContentEncoding, } from "../../db/enums";
import { can, } from "../../users/permissions";
import { forbidden, notFound, } from "../../validation/middleware";
import {
  ErrorResponse,
  MessageIdParams,
  MessageStatusUpdateBody,
  MessageVisibilityUpdateBody,
} from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonNoContent, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { authorizeMessageDelete, } from "./delete-authorization";
import { isServiceError, log, serviceErrorToResponse, } from "./helpers";
import { captureVariantPosition, shiftSelectionAfterRemoval, } from "./swipe-selection";
import type { HandlerOpts, } from "./types";

const authErrors = { 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, };

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { messages: { ":id": { ...; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function updateRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;

  return new Elysia({ name: "messages-update", },)
    .delete(
      `${prefix}/messages/:id`,
      async (ctx,) => {
        const reqAuth = requestAuth(ctx,);
        const actorId = requireUserId(ctx,);
        if (typeof actorId !== "string") { return actorId; }
        const id = (ctx.params as { id: string }).id;
        const rawQuery = (ctx.query as Record<string, unknown> | undefined) ?? {};
        const hardDelete = rawQuery.hard === "true" || rawQuery.hard === true;

        // Shared guard: identical rules to the bulk-delete path, so a batch
        // can never widen what a single delete allows.
        const auth = await authorizeMessageDelete(database, id, actorId, reqAuth.userRole,);
        if (!auth.ok) {
          if (auth.reason === "forbidden") {
            return jsonError({
              message: reqAuth.t?.("messages.cannotEditMessage",) ?? "Cannot edit this message",
              status: HttpStatus.Forbidden,
              code: ErrorCode.Forbidden,
            },);
          }

          return notFound(reqAuth.t?.("messages.messageNotFound",) ?? "Message not found",);
        }

        const removedVariant = await captureVariantPosition(database, id,);

        if (hardDelete) {
          // GDPR / right-to-be-forgotten path: real DELETE wipes the row
          // (ciphertext + plaintext shadow); the migration-068
          // `messages_fts_ad` trigger removes the FTS row, and FK rows in
          // `message_attachments` cascade.
          await database.deleteFrom("messages",).where("id", "=", id,).execute();
          if (removedVariant) { await shiftSelectionAfterRemoval(database, removedVariant,); }
          log().info("Message hard-deleted", { messageId: id, userId: actorId, },);
          return jsonNoContent();
        }

        await database
          .updateTable("messages",)
          .set({ visibility: "hidden_by_user", hidden_by: actorId, },)
          .where("id", "=", id,)
          .execute();

        if (removedVariant) { await shiftSelectionAfterRemoval(database, removedVariant,); }

        return jsonNoContent();
      },
      {
        params: MessageIdParams,
        response: { 204: t.Void(), 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, },
      },
    )
    // ── Edit message content (user messages only) ─────────────
    .patch(
      `${prefix}/messages/:id`,
      async (ctx,) => {
        const reqAuth = requestAuth(ctx,);
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const id = (ctx.params as { id: string }).id;
        const body = ctx.body as { content?: string };
        const newContent = body?.content;

        if (!newContent || typeof newContent !== "string" || newContent.trim().length === 0) {
          return jsonError({
            message: reqAuth.t?.("messages.contentRequired",) ?? "Content is required",
            status: HttpStatus.BadRequest,
            code: ErrorCode.ValidationError,
          },);
        }

        const msg = await database
          .selectFrom("messages",)
          .select(["id", "actor_id", "role", "chat_id",],)
          .where("id", "=", id,)
          .executeTakeFirst();

        if (!msg) { return notFound(reqAuth.t?.("messages.messageNotFound",) ?? "Message not found",); }

        if (msg.actor_id !== userId && !can(reqAuth.userRole, "admin.chat",)) {
          return jsonError({
            message: reqAuth.t?.("messages.cannotEditMessage",) ?? "Cannot edit this message",
            status: HttpStatus.Forbidden,
            code: ErrorCode.Forbidden,
          },);
        }

        if (msg.role !== "user") {
          return jsonError({
            message: reqAuth.t?.("messages.onlyUserEditable",) ?? "Only user messages can be edited",
            status: HttpStatus.BadRequest,
            code: ErrorCode.ValidationError,
          },);
        }

        const access = await checkChatAccess(database, msg.chat_id, userId, reqAuth.userRole,);
        if (!access.ok) { return serviceErrorToResponse(access.error,); }

        const trimmed = newContent.trim();
        let storedContent = trimmed;
        const contentEncoding = "identity";
        let storedKeyId: string | null = null;
        // The plaintext shadow column is always set to what the user typed,
        // unless they sent a pre-encrypted payload (which we cannot index).
        let storedPlaintext: string | null = trimmed;

        if (isEncryptedPayload(trimmed,)) {
          // A client-supplied key id must name a live key of THIS chat and the
          // payload must decrypt under it (BE-1) — the same store boundary the
          // POST path enforces.
          const check = await validateClientEncryptedPayload(database, msg.chat_id, trimmed,);
          if (!check.ok) {
            return jsonError({
              message: check.reason,
              status: HttpStatus.BadRequest,
              code: check.stale ? ErrorCode.StaleChatKey : ErrorCode.BadRequest,
            },);
          }

          storedContent = trimmed;
          storedKeyId = check.keyId;
          storedPlaintext = null;
        } else if (isEncryptionEnabled()) {
          const smk = getSmk()!;
          const enc = await encryptMessageContent({
            database,
            chatId: msg.chat_id,
            actorId: msg.actor_id,
            plaintext: trimmed,
            smk,
            pipeline: {
              threshold: config.encryption.compressThreshold,
              algorithm: config.encryption.compressAlgorithm,
            },
          },);

          storedContent = enc.storedContent;
          storedKeyId = enc.keyId;
        } else {
          await assertChatKeyAvailable(database, msg.chat_id,);
        }

        // Stale invalidation: an edit makes every cached translation of the
        // old content wrong. Rows are additive caches (retranslation is lazy),
        // so they are hard-deleted in the SAME transaction as the content
        // update — a failed edit leaves them untouched, a succeeded edit never
        // leaves stale rows behind.
        await database.transaction().execute(async (trx,) => {
          await trx
            .updateTable("messages",)
            .set({
              content: storedContent,
              key_id: storedKeyId,
              content_plaintext: storedPlaintext,
              content_encoding: contentEncoding as ContentEncoding,
              edited_at: new Date().toISOString(),
            },)
            .where("id", "=", id,)
            .execute();

          await deleteMessageTranslations(trx, id,);
        },);

        log().info("Message edited", { messageId: id, userId, },);
        return jsonResponse({ id, content: storedContent, edited_at: true, },);
      },
      {
        params: t.Object({ id: t.String(), },),
        body: t.Object({ content: t.String(), },),
        response: {
          200: t.Object({ id: t.String(), content: t.String(), edited_at: t.Boolean(), },),
          400: ErrorResponse,
          ...authErrors,
        },
      },
    )
    .put(
      `${prefix}/messages/:id/visibility`,
      async (ctx,) => {
        const reqAuth = requestAuth(ctx,);
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const id = (ctx.params as { id: string }).id;
        const body = ctx.body as typeof MessageVisibilityUpdateBody.static;

        const msgResult = await getMessageWithAccess(database, id, userId, reqAuth.userRole,);
        if (isServiceError(msgResult,)) { return serviceErrorToResponse(msgResult,); }

        // Mutation gate: the read guard above admits any reader of a public
        // chat, but hiding/redacting a message is a write — only the author
        // (or a chat admin) may do it. Mirrors the DELETE/PATCH ownership
        // check below so the public-read branch cannot hide foreign rows.
        const message = msgResult as { actor_id?: string };
        if (message.actor_id !== userId && !can(reqAuth.userRole, "admin.chat",)) {
          return jsonError({
            message: reqAuth.t?.("messages.cannotEditMessage",) ?? "Cannot edit this message",
            status: HttpStatus.Forbidden,
            code: ErrorCode.Forbidden,
          },);
        }

        const removedVariant = body.visibility !== "visible"
          ? await captureVariantPosition(database, id,)
          : null;

        await database
          .updateTable("messages",)
          .set({
            visibility: body.visibility,
            hidden_reason: body.reason ?? null,
          },)
          .where("id", "=", id,)
          .execute();

        if (removedVariant) { await shiftSelectionAfterRemoval(database, removedVariant,); }

        return jsonResponse({ ok: true, },);
      },
      {
        params: MessageIdParams,
        body: MessageVisibilityUpdateBody,
        response: { 200: t.Object({ ok: t.Boolean(), },), ...authErrors, },
      },
    )
    .put(
      `${prefix}/messages/:id/status`,
      async (ctx,) => {
        const reqAuth = requestAuth(ctx,);
        if (!can(reqAuth.userRole, "admin.chat",)) {
          return forbidden(reqAuth.t?.("errors.forbidden",) ?? "Forbidden",);
        }

        const id = (ctx.params as { id: string }).id;
        const body = ctx.body as typeof MessageStatusUpdateBody.static;

        const result = await database
          .updateTable("messages",)
          .set({ status: body.status, },)
          .where("id", "=", id,)
          .executeTakeFirst();

        if (Number(result?.numUpdatedRows ?? 0,) === 0) {
          return notFound(reqAuth.t?.("messages.messageNotFound",) ?? "Message not found",);
        }

        return jsonResponse({ ok: true, },);
      },
      {
        params: MessageIdParams,
        body: MessageStatusUpdateBody,
        response: {
          200: t.Object({ ok: t.Boolean(), },),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
      },
    );
}
