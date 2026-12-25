// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { ErrorResponse, Id, QuestProgressBody, } from "../../validation/schemas";
import { requireAuth, } from "../http-utils";
import { handleProgress, } from "./handlers";

const QuestProgressGetResponse = t.Object({
  questId: t.Optional(t.String(),),
  chatId: t.Optional(t.String(),),
  quest_id: t.Optional(t.String(),),
  chat_id: t.Optional(t.String(),),
  progress: t.Number(),
  id: t.Optional(t.String(),),
  status: t.Optional(t.String(),),
  contributed_events: t.Optional(t.String(),),
  started_at: t.Optional(t.String(),),
  created_at: t.Optional(t.String(),),
  updated_at: t.Optional(t.String(),),
  completed_at: t.Optional(t.Union([t.String(), t.Null(),],),),
}, { additionalProperties: true, },);

const QuestAdvanceResponse = t.Object({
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
        200: QuestAdvanceResponse,
        401: ErrorResponse,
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
        200: QuestProgressGetResponse,
        401: ErrorResponse,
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
