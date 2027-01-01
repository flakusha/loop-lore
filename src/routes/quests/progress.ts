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
import { requireAuth, } from "../http-utils";
import { handleProgress, } from "./handlers";
export const QuestProgressListResponse = ListResponse(QuestResponse,);

const QuestProgressEntryResponse = t.Object({
  questId: t.String(),
  questName: t.String(),
  questType: t.String(),
  previousProgress: t.Number(),
  newProgress: t.Number(),
  target: t.Number(),
  delta: t.Number(),
  milestoneHit: t.Union([t.String(), t.Null(),],),
  completed: t.Boolean(),
},);

const QuestChatProgressRowResponse = t.Object({
  id: t.String(),
  quest_id: t.String(),
  chat_id: t.String(),
  progress: t.Number(),
  status: t.String(),
  contributed_events: t.String(),
  started_at: t.String(),
  created_at: t.String(),
  updated_at: t.String(),
  completed_at: t.Union([t.String(), t.Null(),],),
},);

const QuestChatProgressDefaultResponse = t.Object({
  questId: t.String(),
  chatId: t.String(),
  progress: t.Number(),
},);

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { quests: { ":id": { progress: { ...; }; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function questProgressRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "quests-progress", },)
    .post(`${prefix}/quests/:id/progress`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;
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
        200: QuestProgressEntryResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Update quest progress",
        description: "Update quest progress for a quest. Optionally link to a chat session.",
        tags: ["Quests",],
      },
    },)
    .get(`${prefix}/quests/:id/progress/:chatId`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;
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
        200: t.Union([QuestChatProgressRowResponse, QuestChatProgressDefaultResponse,],),
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Get quest progress by chat",
        description: "Get quest progress for a specific chat session.",
        tags: ["Quests",],
      },
    },);
}
