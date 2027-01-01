// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Story Turns Routes
 *
 * Read-only access to story turns per chat:
 *   GET /api/chats/:id/story-turns       — list turns (paginated)
 *   GET /api/chats/:id/story-turns/:id   — get single turn
 */

import { Elysia, t, } from "elysia";
import { type TurnStatus, turnStatusMachine, } from "../db/enums-story/turns";
import { notFound, } from "../validation/middleware";
import { ErrorResponse, SuccessResponse, } from "../validation/schemas";
import { HttpStatus, jsonError, jsonPaginated, jsonResponse, parsePaginationParams, } from "./http-utils";
import { checkChatOwnership, } from "./http-utils/chat-ownership";
import { type ConfigHandlerOpts, requestAuth, } from "./http-utils/handler-context";

/**
 * @param opts
 * @param opts.database
 * @param opts.config
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function storyTurnsRoutes(opts: ConfigHandlerOpts, prefix = "/api",): Elysia {
  return new Elysia({ name: "story-turns", },)
    .get(`${prefix}/chats/:id/story-turns`, async (ctx,) => {
      const auth = requestAuth(ctx,);
      const { params, request, } = ctx;
      const userId = auth.userId;
      const userRole = auth.userRole;
      const chatId = params.id as string;

      const hasAccess = await checkChatOwnership(
        opts.database,
        chatId,
        userId as string | null,
        userRole as string | null,
      );

      if (!hasAccess) {
        return jsonError(auth.t?.("chats.chatNotFound",) ?? "Chat not found", HttpStatus.NotFound,);
      }

      const searchParams = new URL(request.url,).searchParams;

      const pagination = parsePaginationParams(
        { page: searchParams.get("page",), size: searchParams.get("pageSize",), },
        { defaultPageSize: 50, },
      );

      if (pagination instanceof Response) { return pagination; }

      const { page, pageSize, offset, } = pagination;

      const statusParam = searchParams.get("status",);
      if (statusParam && !turnStatusMachine.isValid(statusParam as TurnStatus,)) {
        return jsonError({ message: "Invalid story turn status", status: HttpStatus.BadRequest, },);
      }

      const statusFilter = statusParam as TurnStatus | null;

      const countResult = await opts.database
        .selectFrom("story_turns",)
        .select(opts.database.fn.countAll().as("total",),)
        .where("chat_id", "=", chatId,)
        .$if(Boolean(statusFilter,), (qb,) => qb.where("status", "=", statusFilter as TurnStatus,),)
        .executeTakeFirst();

      const total = countResult?.total ?? 0;

      const turns = await opts.database
        .selectFrom("story_turns",)
        .selectAll()
        .where("chat_id", "=", chatId,)
        .$if(Boolean(statusFilter,), (qb,) => qb.where("status", "=", statusFilter as TurnStatus,),)
        .orderBy("turn_number", "asc",)
        .limit(pageSize,)
        .offset(offset,)
        .execute();

      return jsonPaginated({ data: turns, total: Number(total,), page, pageSize, },);
    }, {
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "List story turns for a chat",
        description:
          "Returns paginated story turns for a chat, ordered by turn number. Requires chat ownership or admin/solo role.",
        tags: ["Story Turns",],
      },
    },)
    .get(`${prefix}/chats/:id/story-turns/:turnId`, async (ctx,) => {
      const auth = requestAuth(ctx,);
      const { params, } = ctx;
      const userId = auth.userId;
      const userRole = auth.userRole;
      const chatId = params.id as string;
      const turnId = params.turnId as string;

      const hasAccess = await checkChatOwnership(
        opts.database,
        chatId,
        userId as string | null,
        userRole as string | null,
      );

      if (!hasAccess) {
        return jsonError(auth.t?.("story.storyTurnNotFound",) ?? "Story turn not found", HttpStatus.NotFound,);
      }

      const turn = await opts.database
        .selectFrom("story_turns",)
        .selectAll()
        .where("id", "=", turnId,)
        .where("chat_id", "=", chatId,)
        .executeTakeFirst();

      if (!turn) {
        return notFound("Story turn not found",);
      }

      return jsonResponse(turn,);
    }, {
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Get a single story turn",
        description: "Returns a single story turn by ID within a chat. Requires chat ownership or admin/solo role.",
        tags: ["Story Turns",],
      },
    },);
}
