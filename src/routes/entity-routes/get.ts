// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { notFound, } from "../../validation/middleware";
import { ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, } from "../http-utils";
import type { ConfigHandlerOpts, } from "../http-utils/handler-context";
import { markdownResponse, wantsMarkdown, } from "../http-utils/markdown-negotiation";
import { entityPaths, resolveEntityRequest, } from "./context";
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
export function getRoutes(config: EntityConfig, opts: ConfigHandlerOpts, prefix = "/api",): Elysia {
  const { withIdPath, parentParam, } = entityPaths(config, prefix,);

  return new Elysia({ name: `${config.entityPath}-get`, },)
    .get(withIdPath, async (ctx,) => {
      const req = await resolveEntityRequest(config, opts, ctx, parentParam,);
      if (!req) { return notFound(`${config.entityName} not found`,); }

      const entity = await req.db
        .selectFrom(config.tableName,)
        .selectAll()
        .where("id", "=", req.entityId,)
        .where(config.parentFk, "=", req.parentId,)
        .executeTakeFirst();

      if (!entity) { return notFound(`${config.entityName} not found`,); }

      if (config.markdown && wantsMarkdown(ctx.request, (ctx.query as { format?: string } | undefined)?.format,)) {
        return markdownResponse(config.markdown(entity as Record<string, unknown>,), { request: ctx.request, },);
      }

      return jsonResponse(applyResponseTransforms(config, entity,),);
    }, {
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: `Get ${config.entityName}`,
        description: `Get a single ${config.entityName} entity by ID.`,
        tags: [config.entityName,],
      },
    },);
}
