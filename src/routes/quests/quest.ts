// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  ErrorResponse,
  Id,
  QuestResponse,
  QuestUpdateBody,
} from "../../validation/schemas";
import { requireAuth, } from "../http-utils";
import { handleAbandonQuest, handleAcceptQuest, handleQuest, } from "./handlers";

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { quests: { ":id": { get: { ...; }; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function questCrudRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "quests-crud", },)
    .get(`${prefix}/quests/:id`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;
      return handleQuest(database, "GET", ctx.params.id, userId, userRole,);
    }, {
      params: t.Object({ id: Id, },),
      response: {
        200: QuestResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Get quest",
        description: "Get a single quest by ID.",
        tags: ["Quests",],
      },
    },)
    .put(`${prefix}/quests/:id`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;
      return handleQuest(
        database,
        "PUT",
        ctx.params.id,
        userId,
        userRole,
        ctx.body,
      );
    }, {
      params: t.Object({ id: Id, },),
      body: QuestUpdateBody,
      response: {
        200: QuestResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Update quest",
        description: "Update a quest's properties (title, description, status, objectives).",
        tags: ["Quests",],
      },
    },)
    .post(`${prefix}/quests/:id/accept`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;
      return handleAcceptQuest(
        database,
        ctx.params.id,
        userId,
        userRole,
        ctx.body as Record<string, unknown> | undefined,
      );
    }, {
      params: t.Object({ id: Id, },),
      body: t.Object({ assigneeActorId: t.Optional(t.String(),), },),
      response: {
        200: t.Object({ quest: QuestResponse, accepted: t.Boolean(), },),
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        409: ErrorResponse,
        422: ErrorResponse,
        500: ErrorResponse,
      },
      detail: {
        summary: "Accept quest",
        description: "Accept an offered quest (idempotent when already active).",
        tags: ["Quests",],
      },
    },)
    .delete(`${prefix}/quests/:id`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;
      return handleAbandonQuest(database, ctx.params.id, userId, userRole,);
    }, {
      params: t.Object({ id: Id, },),
      response: {
        204: t.Void(),
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Abandon quest",
        description: "Abandon/delete a quest by ID.",
        tags: ["Quests",],
      },
    },);
}
