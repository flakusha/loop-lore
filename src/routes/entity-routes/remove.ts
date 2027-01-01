// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { notFound, } from "../../validation/middleware";
import { ErrorResponse, } from "../../validation/schemas";
import { jsonError, jsonNoContent, } from "../http-utils";
import type { ConfigHandlerOpts, } from "../http-utils/handler-context";
import { entityPaths, resolveEntityRequest, } from "./context";
import type { EntityConfig, } from "./types";

/**
 * @param config
 * @param opts
 * @param opts.database
 * @param opts.config
 * @param prefix
 * @returns Elysia plugin serving the entity delete endpoint.
 */
export function removeRoutes(config: EntityConfig, opts: ConfigHandlerOpts, prefix = "/api",): Elysia {
  const { withIdPath, parentParam, } = entityPaths(config, prefix,);

  return new Elysia({ name: `${config.entityPath}-remove`, },)
    .delete(withIdPath, async (ctx,) => {
      const req = await resolveEntityRequest(config, opts, ctx, parentParam,);
      if (!req) { return notFound(`${config.entityName} not found`,); }

      if (config.writeGuard) {
        const row = (await req.db
          .selectFrom(config.tableName,)
          .selectAll()
          .where("id", "=", req.entityId,)
          .where(config.parentFk, "=", req.parentId,)
          .executeTakeFirst()) ?? null;

        const guard = await config.writeGuard({
          body: {},
          existing: row,
          userId: req.userId,
          userRole: req.userRole,
        },);

        if (!guard.ok) {
          return jsonError({ message: guard.message, status: guard.status, },);
        }
      }

      const result = await req.db
        .deleteFrom(config.tableName,)
        .where("id", "=", req.entityId,)
        .where(config.parentFk, "=", req.parentId,)
        .execute();

      if (result.length === 0) {
        return notFound(`${config.entityName} not found`,);
      }

      return jsonNoContent();
    }, {
      response: {
        204: t.Void(),
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: `Delete ${config.entityName}`,
        description: `Delete a ${config.entityName} entity by ID.`,
        tags: [config.entityName,],
      },
    },);
}
