// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { checkChatAccess, } from "../../chat/service";
import { resubmitMessage, } from "../../chat/service/message-history";
import { SmkMissingError, } from "../../crypto";
import { can, } from "../../users/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import { checkChatMembership, } from "../chat-membership-guard";
import {
  BadRequestError,
  ErrorCode,
  HttpStatus,
  jsonCreated,
  jsonError,
  requireUserId,
  StaleChatKeyError,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { serviceErrorToResponse, } from "./helpers";
import { prepareContentStorage, } from "./post";
import type { HandlerOpts, } from "./types";

const ResubmitParams = t.Object({
  id: t.String(),
  messageId: t.String(),
},);

const ResubmitBody = t.Object({
  content: t.String(),
  branchFromId: t.Optional(t.String(),),
},);

/**
 * POST /chats/:id/messages/:messageId/resubmit — edit a user message and store
 * the edited text as a new branch row parented at that message.
 * @param opts
 * @param prefix
 */
export function resubmitRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;

  return new Elysia({ name: "messages-resubmit", },)
    .post(
      `${prefix}/chats/:id/messages/:messageId/resubmit`,
      async (ctx,) => {
        const reqAuth = requestAuth(ctx,);
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const { id: chatId, messageId, } = ctx.params as { id: string; messageId: string };
        const body = ctx.body as typeof ResubmitBody.static;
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
          .where("id", "=", messageId,)
          .executeTakeFirst();

        if (!msg || msg.chat_id !== chatId) {
          return jsonError({
            message: reqAuth.t?.("messages.messageNotFound",) ?? "Message not found",
            status: HttpStatus.NotFound,
            code: ErrorCode.NotFound,
          },);
        }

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

        const access = await checkChatAccess(database, chatId, userId, reqAuth.userRole,);
        if (!access.ok) { return serviceErrorToResponse(access.error,); }

        const membership = await checkChatMembership(database, chatId, userId, reqAuth.userRole,);
        if (!membership.ok) { return serviceErrorToResponse(membership.error,); }

        const trimmed = newContent.trim();
        let stored;
        try {
          stored = await prepareContentStorage(database, config, chatId, msg.actor_id, trimmed,);
        } catch (error) {
          if (error instanceof StaleChatKeyError) {
            return jsonError({
              message: error.message,
              status: HttpStatus.BadRequest,
              code: ErrorCode.StaleChatKey,
            },);
          }

          if (error instanceof BadRequestError) {
            return jsonError({
              message: error.message,
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          if (error instanceof SmkMissingError) {
            return jsonError({
              message: error.message,
              status: HttpStatus.ServiceUnavailable,
              code: ErrorCode.ServiceUnavailable,
            },);
          }

          throw error;
        }

        const branchFromId = body.branchFromId ? body.branchFromId : undefined;
        const result = await resubmitMessage(database, {
          chatId,
          messageId,
          branchFromId,
          content: stored.storedContent,
          contentEncoding: stored.contentEncoding,
          storedKeyId: stored.storedKeyId,
          storedPlaintext: stored.storedPlaintext,
        },);

        if (!result.ok) {
          if (result.code === "cross_chat") {
            return jsonError({
              message: reqAuth.t?.("messages.messageNotFound",) ?? "Message not found",
              status: HttpStatus.NotFound,
              code: ErrorCode.NotFound,
            },);
          }

          return jsonError({
            message: reqAuth.t?.("messages.messageNotFound",) ?? result.message,
            status: HttpStatus.NotFound,
            code: ErrorCode.NotFound,
          },);
        }

        return jsonCreated({
          id: result.newMessageId,
          parentMessageId: result.parentMessageId,
        },);
      },
      {
        params: ResubmitParams,
        body: ResubmitBody,
        response: {
          201: t.Object({ id: t.String(), parentMessageId: t.String(), },),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
          503: ErrorResponse,
        },
      },
    );
}
