// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { createLogger, } from "../../logger";
import { notFound, } from "../../validation/middleware";
import { ErrorResponse, } from "../../validation/schemas";
import { jsonError, jsonResponse, } from "../http-utils";
import type { ConfigHandlerOpts, } from "../http-utils/handler-context";
import { checkOwnership, entityDb, entityPaths, readEntityAuth, readEntityParams, } from "./context";
import type { EntityConfig, } from "./types";

const log = createLogger().child({ module: "entity-batch-remove", },);

const MAX_BATCH = 200;

export function batchRemoveRoutes(config: EntityConfig, opts: ConfigHandlerOpts, prefix = "/api",): Elysia {
  const { withIdPath, parentParam, } = entityPaths(config, prefix,);
  const collectionPath = withIdPath.replace("/:entityId", "",);
  const batchPath = `${collectionPath}/batch/delete`;

  return new Elysia({ name: `${config.entityPath}-batch-remove`, },)
    .post(batchPath, async (ctx,) => {
      const db = entityDb(opts.database,);
      const params = readEntityParams(ctx.params,);
      const parentId = params[parentParam];
      const { userId, userRole, } = readEntityAuth(ctx,);
      if (!parentId) { return notFound(`${config.entityName} not found`,); }

      const ownershipOk = await checkOwnership(opts.database, config, parentId, userId, userRole,);
      if (!ownershipOk) { return notFound(`${config.entityName} not found`,); }

      const ids = ((ctx.body as { ids?: string[] } | undefined)?.ids) ?? [];
      if (!Array.isArray(ids,) || ids.length === 0 || ids.length > MAX_BATCH) {
        return jsonError({ message: `ids must be 1-${MAX_BATCH}`, status: 422, },);
      }

      const succeeded: string[] = [];
      const failed: { id: string; reason: string }[] = [];

      for (const entityId of ids) {
        try {
          if (config.writeGuard) {
            const row = (await db
              .selectFrom(config.tableName,)
              .selectAll()
              .where("id", "=", entityId,)
              .where(config.parentFk, "=", parentId,)
              .executeTakeFirst()) ?? null;

            if (row === null) {
              failed.push({ id: entityId, reason: "not found", },);
              continue;
            }

            const guard = await config.writeGuard({ body: {}, existing: row, userId, userRole, },);
            if (!guard.ok) {
              failed.push({ id: entityId, reason: guard.message, },);
              continue;
            }
          }

          const result = await db
            .deleteFrom(config.tableName,)
            .where("id", "=", entityId,)
            .where(config.parentFk, "=", parentId,)
            .executeTakeFirst();

          if (result.numDeletedRows === 0n) {
            failed.push({ id: entityId, reason: "not found", },);
          } else { succeeded.push(entityId,); }
        } catch (err) {
          log.error("Batch entity delete failed", err instanceof Error ? err : undefined, { entityId, },);
          failed.push({ id: entityId, reason: "delete failed", },);
        }
      }

      return jsonResponse({ ok: failed.length === 0, succeeded, failed, },);
    }, {
      body: t.Object({ ids: t.Array(t.String(), { minItems: 1, maxItems: MAX_BATCH, },), },),
      response: {
        200: t.Object({
          ok: t.Boolean(),
          succeeded: t.Array(t.String(),),
          failed: t.Array(t.Object({ id: t.String(), reason: t.String(), },),),
        },),
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: `Batch delete ${config.entityName}`,
        description: `Batch delete ${config.entityName} entities by ID (max ${MAX_BATCH}).`,
        tags: [config.entityName,],
      },
    },);
}
