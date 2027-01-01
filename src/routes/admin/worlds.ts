// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { sql, } from "kysely";
import { escapeLike, } from "../../search/query";
import { ErrorResponse, PaginationQuery, WorldIdParams, } from "../../validation/schemas";
import {
  AdminPaginatedEnvelope,
  AdminWorldDetail,
  AdminWorldRow,
} from "../../validation/schemas/responses";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonNoContent,
  jsonResponse,
  parsePagination,
  withPermissionAuth,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { admin: { worlds: { ...; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function worldsRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return (
    new Elysia({ name: "admin-worlds", },)
      // ── World management ───────────────────────────────────
      .get(
        `${prefix}/admin/worlds`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
            const url = new URL(ctx.request.url,);
            const { page, pageSize, } = parsePagination(url.searchParams,);
            const offset = (page - 1) * pageSize;
            const q = url.searchParams.get("q",);

            let countQuery = opts.database
              .selectFrom("worlds",)
              .select(opts.database.fn.countAll<number>().as("total",),);

            let listQuery = opts.database
              .selectFrom("worlds",)
              .select(["id", "name", "description", "owner_id", "created_at", "updated_at",],)
              .orderBy("created_at", "desc",)
              .limit(pageSize,)
              .offset(offset,);

            if (q) {
              const like = `%${escapeLike(q,)}%`;
              countQuery = countQuery.where(sql<boolean>`name like ${like} escape '\\'`,);
              listQuery = listQuery.where(sql<boolean>`name like ${like} escape '\\'`,);
            }

            const countResult = await countQuery.executeTakeFirst();
            const total = countResult?.total ?? 0;
            const worlds = await listQuery.execute();

            return jsonResponse({ data: worlds, total, page, pageSize, },);
          },);
        },
        {
          query: PaginationQuery,
          response: {
            200: AdminPaginatedEnvelope(AdminWorldRow,),
            401: ErrorResponse,
            403: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .get(
        `${prefix}/admin/worlds/:id`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
            const { id, } = ctx.params as { id: string };
            const world = await opts.database
              .selectFrom("worlds",)
              .selectAll()
              .where("id", "=", id,)
              .executeTakeFirst();

            if (!world) {
              return jsonError({
                message: requestAuth(ctx,).t?.("admin.worldNotFound",) ?? "World not found",
                status: HttpStatus.NotFound,
                code: ErrorCode.NotFound,
              },);
            }

            const locationCount = await opts.database
              .selectFrom("locations",)
              .select(opts.database.fn.countAll<number>().as("n",),)
              .where("world_id", "=", id,)
              .executeTakeFirst();

            return jsonResponse({
              ...world,
              locationCount: locationCount?.n ?? 0,
            },);
          },);
        },
        {
          params: WorldIdParams,
          response: {
            200: AdminWorldDetail,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .delete(
        `${prefix}/admin/worlds/:id`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
            const { id, } = ctx.params as { id: string };
            await opts.database.deleteFrom("worlds",).where("id", "=", id,).execute();
            return jsonNoContent();
          },);
        },
        {
          params: WorldIdParams,
          response: { 204: t.Void(), 401: ErrorResponse, 403: ErrorResponse, 422: ErrorResponse, },
        },
      )
      .post(
        `${prefix}/admin/worlds/batch/delete`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
            const ids = (ctx.body as { ids: string[] }).ids;
            const succeeded = [];
            const failed = [];
            for (const id of ids) {
              try {
                const result = await opts.database.deleteFrom("worlds",).where("id", "=", id,).executeTakeFirst();
                if (result.numDeletedRows === 0n) {
                  failed.push({ id: id, reason: "not found", },);
                } else {
                  succeeded.push(id,);
                }
              } catch (e) {
                failed.push({ id: id, reason: "error", },);
              }
            }

            return jsonResponse({ ok: failed.length === 0, succeeded: succeeded, failed: failed, },);
          },);
        },
        {
          body: t.Object({ ids: t.Array(t.String(), { minItems: 1, maxItems: 100, },), },),
          response: {
            200: t.Object({
              ok: t.Boolean(),
              succeeded: t.Array(t.String(),),
              failed: t.Array(t.Object({ id: t.String(), reason: t.String(), },),),
            },),
            401: ErrorResponse,
            403: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
  );
}
