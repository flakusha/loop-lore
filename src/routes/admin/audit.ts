// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { sql, } from "kysely";
import { escapeLike, } from "../../search/query";
import { can, } from "../../users/permissions";
import { ErrorResponse, PaginationQuery, } from "../../validation/schemas";
import { AdminAuditRow, AdminPaginatedEnvelope, } from "../../validation/schemas/responses";
import {
  ErrorCode,
  extractAuth,
  HttpStatus,
  jsonError,
  jsonResponse,
  parsePagination,
  requirePermissionUserId,
  withPermissionAuth,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { auditExportRoutes, } from "./audit-export-routes";
import type { AdminRouteOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { admin: { audit: { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function auditRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return (
    new Elysia({ name: "admin-audit", },)
      // ── Audit log ──────────────────────────────────────────
      .get(
        `${prefix}/admin/audit`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
            const url = new URL(ctx.request.url,);
            const { page, pageSize, } = parsePagination(url.searchParams,);
            const offset = (page - 1) * pageSize;
            const eventType = url.searchParams.get("event_type",);
            const userIdFilter = url.searchParams.get("user_id",);
            const entityType = url.searchParams.get("entity_type",);
            // Cap `q` to prevent LIKE-DoS on large audit tables; long LIKE
            // patterns with leading wildcards scan every row.
            const rawQ = url.searchParams.get("q",);
            const q = rawQ && rawQ.length > 200 ? rawQ.slice(0, 200,) : rawQ;

            // NSFW gate events (`nsfw.gate.*`) carry hashed user/chat identifiers and
            // the closed-enum gate reason. Reading them requires the dedicated
            // `admin.audit.nsfw` capability on top of `admin.system`.
            const isNsfwEventQuery = eventType?.startsWith("nsfw.gate.",) ?? false;
            const { userRole, } = extractAuth(ctx,);
            const canSeeNsfw = can(userRole, "admin.audit.nsfw",);
            if (isNsfwEventQuery && !canSeeNsfw) {
              return jsonError({
                message: requestAuth(ctx,).t?.("admin.nsfwAuditAccessRequired",) ?? "NSFW audit access required",
                status: HttpStatus.Forbidden,
                code: ErrorCode.Forbidden,
              },);
            }

            let query = opts.database
              .selectFrom("log_entries",)
              .select([
                "id",
                "level",
                "message",
                "module",
                "event_type",
                "entity_type",
                "entity_id",
                "user_id",
                "session_id",
                "request_id",
                "meta",
                "action",
                "timestamp",
                "time",
                "created_at",
              ],)
              .orderBy("created_at", "desc",)
              .limit(pageSize,)
              .offset(offset,);

            if (eventType) {
              query = query.where("event_type", "=", eventType,);
            }

            if (!canSeeNsfw) {
              query = query.where((eb,) =>
                eb.or([
                  eb("event_type", "is", null,),
                  eb("event_type", "not like", "nsfw.gate.%",),
                ],)
              );
            }

            if (userIdFilter) {
              query = query.where("user_id", "=", userIdFilter,);
            }

            if (entityType) {
              query = query.where("entity_type", "=", entityType,);
            }

            if (q) {
              // Retention decision: the LIKE scan stays — the retention cron
              // bounds the table and q is length-capped at the query schema.
              const like = `%${escapeLike(q,)}%`;
              query = query.where(sql<boolean>`message like ${like} escape '\\'`,);
            }

            const entries = await query.execute();

            let countQuery = opts.database
              .selectFrom("log_entries",)
              .select(opts.database.fn.countAll<number>().as("total",),);

            if (eventType) {
              countQuery = countQuery.where("event_type", "=", eventType,);
            }

            if (!canSeeNsfw) {
              countQuery = countQuery.where((eb,) =>
                eb.or([
                  eb("event_type", "is", null,),
                  eb("event_type", "not like", "nsfw.gate.%",),
                ],)
              );
            }

            if (userIdFilter) {
              countQuery = countQuery.where("user_id", "=", userIdFilter,);
            }

            if (entityType) {
              countQuery = countQuery.where("entity_type", "=", entityType,);
            }

            if (q) {
              const like = `%${escapeLike(q,)}%`;
              countQuery = countQuery.where(sql<boolean>`message like ${like} escape '\\'`,);
            }

            const countResult = await countQuery.executeTakeFirst();
            const total = countResult?.total ?? 0;

            return jsonResponse({ data: entries, total, page, pageSize, },);
          },);
        },
        {
          query: PaginationQuery,
          response: {
            200: AdminPaginatedEnvelope(AdminAuditRow,),
            401: ErrorResponse,
            403: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .use(auditExportRoutes(opts, prefix,),)
      .get(`${prefix}/admin/audit/:id`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const { id, } = ctx.params as { id: string };
        const entry = await opts.database
          .selectFrom("log_entries",)
          .select([
            "id",
            "level",
            "message",
            "module",
            "event_type",
            "entity_type",
            "entity_id",
            "user_id",
            "session_id",
            "request_id",
            "meta",
            "action",
            "timestamp",
            "time",
            "created_at",
          ],)
          .where("id", "=", id,)
          .executeTakeFirst();

        if (!entry) {
          return jsonError({
            message: requestAuth(ctx,).t?.("admin.logEntryNotFound",) ?? "Log entry not found",
            status: HttpStatus.NotFound,
            code: ErrorCode.NotFound,
          },);
        }

        if (entry.event_type?.startsWith("nsfw.gate.",) && !can(extractAuth(ctx,).userRole, "admin.audit.nsfw",)) {
          return jsonError({
            message: requestAuth(ctx,).t?.("admin.nsfwAuditAccessRequired",) ?? "NSFW audit access required",
            status: HttpStatus.Forbidden,
            code: ErrorCode.Forbidden,
          },);
        }

        return jsonResponse(entry,);
      }, {
        params: t.Object({ id: t.String(), },),
        response: {
          200: t.Any(),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
      },)
  );
}
