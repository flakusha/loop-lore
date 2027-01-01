// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { HttpStatus, jsonError, jsonPaginated, parsePaginationParams, } from "../http-utils";
import type { ConfigHandlerOpts, } from "../http-utils/handler-context";
import { markdownResponse, wantsMarkdown, } from "../http-utils/markdown-negotiation";
import { checkOwnership, entityDb, entityPaths, readEntityAuth, readEntityParams, } from "./context";
import { applyResponseTransforms, } from "./helpers";
import type { EntityConfig, } from "./types";

/**
 * @param config
 * @param opts
 * @param opts.database
 * @param opts.config
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function listRoutes(config: EntityConfig, opts: ConfigHandlerOpts, prefix = "/api",): Elysia {
  const { basePath, parentParam, } = entityPaths(config, prefix,);

  return new Elysia({ name: `${config.entityPath}-list`, },)
    .get(basePath, async (ctx,) => {
      const db = entityDb(opts.database,);
      const params = readEntityParams(ctx.params,);
      const parentId = params[parentParam];
      const { userId, userRole, } = readEntityAuth(ctx,);
      const searchParams = new URL(ctx.request.url,).searchParams;
      if (!parentId) {
        return jsonError({ message: `${config.entityName} not found`, status: HttpStatus.NotFound, },);
      }

      const ownershipOk = await checkOwnership(opts.database, config, parentId, userId, userRole,);
      if (!ownershipOk) {
        return jsonError({ message: `${config.entityName} not found`, status: HttpStatus.NotFound, },);
      }

      const pagination = parsePaginationParams(
        { page: searchParams.get("page",), size: searchParams.get("pageSize",), },
        { defaultPageSize: 50, },
      );

      if (pagination instanceof Response) { return pagination; }
      const { page, pageSize, offset, } = pagination;

      let countQuery = db
        .selectFrom(config.tableName,)
        .select(db.fn.countAll().as("total",),)
        .where(config.parentFk, "=", parentId,);

      let listQuery = db.selectFrom(config.tableName,).selectAll().where(config.parentFk, "=", parentId,);

      if (config.filterField) {
        const filterValue = searchParams.get(config.filterField.param,);
        // Kysely builders are immutable — `where()` returns a NEW builder, so
        // discarding the result left the filter off both queries and the list
        // answered with every row of the parent while claiming to be filtered.
        if (filterValue) {
          countQuery = countQuery.where(config.filterField.column, "=", filterValue,);
          listQuery = listQuery.where(config.filterField.column, "=", filterValue,);
        }
      }

      const countResult = await countQuery.executeTakeFirst();
      const total = Number(countResult?.total ?? 0,);

      let query = listQuery;
      for (const ob of config.orderBy) {
        query = query.orderBy(ob.column, ob.dir,);
      }

      const entities = await query.limit(pageSize,).offset(offset,).execute();
      const mapped = Array.from(entities, (e,) => applyResponseTransforms(config, e,),);
      if (config.enrichListRows) {
        await config.enrichListRows(db, mapped,);
      }

      if (config.markdown && wantsMarkdown(ctx.request, searchParams.get("format",),)) {
        const formatRow = config.markdown;

        return markdownResponse(Array.from(entities, (e,) => formatRow(e as Record<string, unknown>,),).join("\n\n",), {
          request: ctx.request,
        },);
      }

      return jsonPaginated({ data: mapped, total, page, pageSize, },);
    }, {
      response: {
        200: config.markdown ? t.Any() : SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: `List ${config.entityName}`,
        description: `List all ${config.entityName} entities for a parent. Paginated.`,
        tags: [config.entityName,],
      },
    },);
}
