// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat Context Routes
 *
 * Endpoints for context window monitoring and message regeneration:
 *   GET  /api/chats/:id/context       — Get context window state (token usage)
 *   POST /api/messages/regenerate     — Regenerate a specific message (quick-regen)
 *
 * Elysia plugin — uses auth guard for authentication.
 *
 * Barrel facade — registration point/name (`chat-context`) preserved so the
 * `elysia-app.ts` wiring is unchanged.
 */
import { Elysia, t, } from "elysia";
import { ChatIdParams, ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { HttpStatus, jsonError, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import {
  handleGetContext,
  handleRegenerateMessage,
  validateRegenerateBody,
} from "./handlers";
import type { HandlerOpts, } from "./types";

export type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function chatContextRoutes(opts: HandlerOpts, prefix = "/api",): Elysia {
  const { database, config, } = opts;

  const regenerateBodySchema = t.Object({
    chatId: t.String(),
    messageId: t.String(),
    parentId: t.Optional(t.String(),),
  },);

  return new Elysia({ name: "chat-context", },)
    .get(
      `${prefix}/chats/:id/context`,
      async (ctx,) => {
        const { id: chatId, } = ctx.params;
        const { userId, userRole, } = requestAuth(ctx,);
        return handleGetContext(database, chatId, userId, userRole, config,);
      },
      {
        params: ChatIdParams,
        response: {
          200: SuccessResponse,
          401: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
      },
    )
    .post(
      `${prefix}/messages/regenerate`,
      async (ctx,) => {
        const body = ctx.body as unknown;
        const input = validateRegenerateBody(body,);
        if (!input) {
          return jsonError({ message: "chatId and messageId are required", status: HttpStatus.BadRequest, },);
        }

        const { userId, userRole, } = requestAuth(ctx,);
        return handleRegenerateMessage(
          database,
          input.chatId,
          input.messageId,
          input.parentId,
          userId,
          userRole,
        );
      },
      {
        body: regenerateBodySchema,
        response: {
          200: SuccessResponse,
          401: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
      },
    );
}
