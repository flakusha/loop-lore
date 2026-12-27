// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, } from "elysia";
import { convertChatToGroup, } from "../../chat/service";
import { ChatIdParams, ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import {
  HttpStatus,
  type HttpStatusCode,
  jsonError,
  jsonResponse,
  requireUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 */
export function convertToGroupRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chats-convert-to-group", },)
      .post(
        `${prefix}/chats/:id/convert-to-group`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const id = (ctx.params as { id: string }).id;

          const result = await convertChatToGroup(
            database,
            id,
            userId,
// hint: Logic changed on both sides. Requires understanding intent of each change.
            requestAuth(ctx,).userRole,
          );

          if ("code" in result) {
            const statusMap: Record<string, HttpStatusCode> = {
              not_found: HttpStatus.NotFound,
              conflict: HttpStatus.Conflict,
              bad_request: HttpStatus.BadRequest,
              forbidden: HttpStatus.Forbidden,
            };

            return jsonError(result.message, statusMap[result.code] ?? HttpStatus.Forbidden, result.code,);
          }

          return jsonResponse({ ok: true, chatId: result.chatId, addedParticipantIds: result.addedParticipantIds, },);
        },
        {
          params: ChatIdParams,
          response: {
            200: SuccessResponse,
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            409: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
  );
}
