// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  ErrorResponse,
  ListResponse,
  QuestCreateBody,
  QuestResponse,
} from "../../validation/schemas";
import { parsePaginationParams, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { handleCreateQuest, handleListQuests, } from "./handlers";

export const WorldQuestListResponse = ListResponse(QuestResponse,);

const QuestCreatedResponse = t.Object({
  id: t.String(),
  meta: t.Optional(t.Any(),),
},);

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { worlds: { ":worldId": { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function questWorldRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "quests-world", },)
    .get(`${prefix}/worlds/:worldId/quests`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const pagination = parsePaginationParams(
        { page: ctx.query?.page, size: ctx.query?.pageSize, },
        { defaultPageSize: 20, },
      );

      if (pagination instanceof Response) { return pagination; }
      return handleListQuests(
        database,
        ctx.params.worldId as string,
        pagination.page,
        pagination.pageSize,
        userId,
        userRole,
        typeof ctx.query?.status === "string" ? ctx.query.status : undefined,
      );
    }, {
      response: {
        200: WorldQuestListResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "List world quests",
        description: "List quests in a world. Paginated.",
        tags: ["Quests",],
      },
    },)
    .post(
      `${prefix}/worlds/:worldId/quests`,
      async (ctx,) => {
        const { userId, userRole, } = requestAuth(ctx,);
        return handleCreateQuest(
          database,
          ctx.params.worldId as string,
          userId,
          userRole,
          ctx.body as Record<string, unknown>,
        );
      },
      {
        body: QuestCreateBody,
        response: {
          201: QuestCreatedResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Create quest",
          description: "Create a new quest in a world.",
          tags: ["Quests",],
        },
      },
    );
}
