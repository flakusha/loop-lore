// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  ErrorResponse,
  Id,
  ListResponse,
  QuestProgressBody,
  QuestResponse,
} from "../../validation/schemas";
import { requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { handleProgress, } from "./handlers";
export const QuestProgressListResponse = ListResponse(QuestResponse,);

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { quests: { ":id": { progress: { ...; }; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function questProgressRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "quests-progress", },)
    .post(`${prefix}/quests/:id/progress`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const { userRole, } = requestAuth(ctx,);
      return handleProgress(
        database,
        ctx.params.id,
        undefined,
        userId,
        userRole,
        ctx.body,
      );
    }, {
      params: t.Object({ id: Id, },),
      body: QuestProgressBody,
      response: {
        200: QuestResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Update quest progress",
        description: "Update quest progress for a quest. Optionally link to a chat session.",
        tags: ["Quests",],
      },
    },)
    .get(`${prefix}/quests/:id/progress/:chatId`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const { userRole, } = requestAuth(ctx,);
      return handleProgress(
        database,
        ctx.params.id,
        ctx.params.chatId,
        userId,
        userRole,
      );
    }, {
      params: t.Object({ id: Id, chatId: Id, },),
      response: {
        200: QuestProgressListResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Get quest progress by chat",
        description: "Get quest progress for a specific chat session.",
        tags: ["Quests",],
      },
    },);
}
