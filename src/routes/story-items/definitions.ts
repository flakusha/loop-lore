// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  ErrorResponse,
  Id,
  ListResponse,
  StoryItemDefinitionCreateBody,
  StoryItemDefinitionUpdateBody,
  StoryItemResponse,
} from "../../validation/schemas";
import { extractAuth, parsePaginationParams, routeSpec, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { requireWorldOwner, } from "../worlds/access";
import { handleBulkDeleteDefinitions, } from "./definitions-bulk-delete";
import { handleDefinition, handleDefinitions, handleDeleteDefinition, } from "./handlers";
import { handleApproveDefinition, handlePendingDefinitions, } from "./review";
export const StoryItemDefinitionListResponse = ListResponse(StoryItemResponse,);

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { worlds: { ":worldId": { ...; }; }; }; } & { ...; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function storyItemDefinitionsRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "story-items-definitions", },)
    .get(`${prefix}/worlds/:worldId/items/:itemId`, async (ctx,) => {
      const { userId, } = requestAuth(ctx,);
      const { userRole, } = requestAuth(ctx,);
      const { worldId, itemId, } = ctx.params;
      return handleDefinition(database, "GET", worldId, itemId, userId, userRole,);
    }, {
      params: t.Object({ worldId: Id, itemId: Id, },),
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Get item definition",
        description: "Get a single item definition by ID.",
        tags: ["Story Items",],
      },
    },)
    .put(`${prefix}/worlds/:worldId/items/:itemId`, async (ctx,) => {
      const { userId, } = requestAuth(ctx,);
      const { userRole, } = requestAuth(ctx,);
      const { worldId, itemId, } = ctx.params;
      return handleDefinition(database, "PUT", worldId, itemId, userId, userRole, ctx.body as Record<string, unknown>,);
    }, {
      params: t.Object({ worldId: Id, itemId: Id, },),
      body: StoryItemDefinitionUpdateBody,
      response: {
        200: t.Any(),
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Update item definition",
        description: "Update an item definition's properties (name, description, category, rarity, etc).",
        tags: ["Story Items",],
      },
    },)
    .delete(`${prefix}/worlds/:worldId/items/:itemId`, async (ctx,) => {
      const { userId, } = requestAuth(ctx,);
      const { userRole, } = requestAuth(ctx,);
      const { worldId, itemId, } = ctx.params;
      return handleDeleteDefinition(database, worldId, itemId, userId, userRole,);
    }, {
      params: t.Object({ worldId: Id, itemId: Id, },),
      response: {
        204: t.Void(),
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Delete item definition",
        description: "Delete an item definition and all its instances.",
        tags: ["Story Items",],
      },
    },)
    .post(
      `${prefix}/worlds/:worldId/items/batch/delete`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId as string, userId, userRole,);
        if (worldErr) { return worldErr; }
        const ids = (ctx.body as { ids: string[] }).ids;
        return handleBulkDeleteDefinitions(database, ctx.params.worldId as string, ids,);
      },
      {
        body: t.Object({ ids: t.Array(t.String(), { minItems: 1, maxItems: 200, },), },),
        ...routeSpec({
          response: {
            200: t.Object({
              ok: t.Boolean(),
              succeeded: t.Array(t.String(),),
              failed: t.Array(t.Object({ id: t.String(), reason: t.String(), },),),
            },),
            403: ErrorResponse,
            422: ErrorResponse,
          },
          summary: "Batch delete item definitions",
          description: "Batch delete item definitions by ID (max 200), reporting per-ID failures.",
          tags: ["Story Items",],
        },),
      },
    )
    .get(`${prefix}/worlds/:worldId/items`, async (ctx,) => {
      const { userId, } = requestAuth(ctx,);
      const { userRole, } = requestAuth(ctx,);
      const { worldId, } = ctx.params;
      const category = ctx.query?.category as string | undefined;
      const pagination = parsePaginationParams(
        { page: ctx.query?.page, size: ctx.query?.pageSize, },
        { defaultPageSize: 20, },
      );

      if (pagination instanceof Response) { return pagination; }
      return handleDefinitions(
        database,
        "GET",
        worldId,
        userId,
        userRole,
        pagination.page,
        pagination.pageSize,
        category,
      );
    }, {
      params: t.Object({ worldId: Id, },),
      response: {
        200: t.Object({
          data: t.Array(t.Any(),),
          pagination: t.Object({
            page: t.Number(),
            pageSize: t.Number(),
            total: t.Number(),
            totalPages: t.Number(),
          },),
        },),
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "List item definitions",
        description: "List all item definitions in a world, optionally filtered by category. Paginated.",
        tags: ["Story Items",],
      },
    },)
    .post(`${prefix}/worlds/:worldId/items`, async (ctx,) => {
      const { userId, } = requestAuth(ctx,);
      const { userRole, } = requestAuth(ctx,);
      const { worldId, } = ctx.params;
      return handleDefinitions(
        database,
        "POST",
        worldId,
        userId,
        userRole,
        1,
        20,
        undefined,
        ctx.body as Record<string, unknown>,
      );
    }, {
      params: t.Object({ worldId: Id, },),
      body: StoryItemDefinitionCreateBody,
      response: {
        201: t.Object({ id: t.String(), },),
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        409: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Create item definition",
        description: "Create a new item definition in a world. Requires a name.",
        tags: ["Story Items",],
      },
    },)
    .get(`${prefix}/worlds/:worldId/items/pending`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, } = ctx.params;
      return handlePendingDefinitions(database, worldId, userId, userRole,);
    }, {
      params: t.Object({ worldId: Id, },),
      response: {
        200: t.Object({ data: t.Array(t.Any(),), total: t.Number(), },),
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: { summary: "List pending item definitions (world owner)", tags: ["Story Items",], },
    },)
    .post(`${prefix}/worlds/:worldId/items/:itemId/approve`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, itemId, } = ctx.params;
      return handleApproveDefinition(database, worldId, itemId, userId, userRole,);
    }, {
      params: t.Object({ worldId: Id, itemId: Id, },),
      response: {
        200: t.Object({ ok: t.Boolean(), id: t.String(), },),
        403: ErrorResponse,
        404: ErrorResponse,
      },
      detail: { summary: "Approve a pending item definition (world owner)", tags: ["Story Items",], },
    },);
}
