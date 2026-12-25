// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  ErrorResponse,
  Id,
  PaginationQuery,
  WorldStateCreateBody,
} from "../../validation/schemas";
import { parsePaginationParams, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { handleWorldStates, } from "./handlers";

const worldStateListItem = t.Object({ id: t.String(), },);

const worldStatesListResponse = t.Object({
  data: t.Array(t.Object({ id: t.String(), },),),
  pagination: t.Object({
    total: t.Number(),
    page: t.Number(),
    pageSize: t.Number(),
    totalPages: t.Number(),
  },),
},);

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { worlds: { ":worldId": { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function storyWorldStateRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "story-states-world", },)
    .get(`${prefix}/worlds/:worldId/states`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, } = ctx.params;
      const pagination = parsePaginationParams(
        { page: ctx.query?.page, size: ctx.query?.pageSize, },
        { defaultPageSize: 20, },
      );

      if (pagination instanceof Response) { return pagination; }
      return handleWorldStates(
        database,
        "GET",
        worldId,
        userId,
        userRole,
        pagination.page,
        pagination.pageSize,
      );
    }, {
      params: t.Object({ worldId: Id, },),
      query: PaginationQuery,
      response: {
        200: worldStatesListResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "List world states",
        description: "List all world states for a world. Paginated.",
        tags: ["Story States",],
      },
    },)
    .post(`${prefix}/worlds/:worldId/states`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, } = ctx.params;
      return handleWorldStates(
        database,
        "POST",
        worldId,
        userId,
        userRole,
        1,
        20,
        ctx.body as Record<string, unknown>,
      );
    }, {
      params: t.Object({ worldId: Id, },),
      body: WorldStateCreateBody,
      response: {
        201: t.Object({ id: t.String(), },),
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Create world state",
        description: "Create a new world state snapshot for a world.",
        tags: ["Story States",],
      },
    },);
}
