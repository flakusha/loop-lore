// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { sql, } from "kysely";
import { escapeLike, } from "../../search/query";
import { can, } from "../../users/permissions";
import { jsonStringifyOr, } from "../../utils";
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
import type { AdminRouteOpts, } from "./types";

/** Columns an audit export may contain. Export SELECTs only these, so raw
 * payload columns (meta, user_id, session_id, request_id) never leave the DB. */
const AUDIT_EXPORT_FIELDS = [
  "id",
  "level",
  "module",
  "event_type",
  "entity_type",
  "entity_id",
  "action",
  "message",
  "created_at",
] as const;

const AUDIT_EXPORT_LIMIT = 10_000;

/** Scrub secrets/PII that can appear inline in a free-text log field. */
function redactExportText(value: string | null,): string | null {
  if (value === null) { return null; }
  return value
    .replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]",)
    .replace(
      /\b(password|passwd|pwd|secret|token|api[_-]?key|apikey|authorization|cookie|session[_-]?id)\b\s*[:=]\s*\S+/gi,
      "$1=[REDACTED]",
    )
    .replace(
      /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|gho_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,})\b/g,
      "[REDACTED]",
    )
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED]",);
}

function csvCell(value: unknown,): string {
  return `"${String(value ?? "",).replace(/"/g, '""',)}"`;
}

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
            if (isNsfwEventQuery && !can(userRole, "admin.audit.nsfw",)) {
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
            403: ErrorResponse,
          },
        },
      )
      .get(`${prefix}/admin/audit/export`, async (ctx,) => {
        return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
          const url = new URL(ctx.request.url,);
          const format = url.searchParams.get("format",) ?? "json";
          if (format !== "json" && format !== "csv") {
            return jsonError({
              message: "format must be json or csv",
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          const eventType = url.searchParams.get("event_type",);
          const userIdFilter = url.searchParams.get("user_id",);
          const entityType = url.searchParams.get("entity_type",);

          // Same NSFW gate as the list route: nsfw.gate.* needs the dedicated capability.
          const { userRole, } = extractAuth(ctx,);
          if (eventType?.startsWith("nsfw.gate.",) && !can(userRole, "admin.audit.nsfw",)) {
            return jsonError({
              message: requestAuth(ctx,).t?.("admin.nsfwAuditAccessRequired",) ?? "NSFW audit access required",
              status: HttpStatus.Forbidden,
              code: ErrorCode.Forbidden,
            },);
          }

          let query = opts.database
            .selectFrom("log_entries",)
            .select([...AUDIT_EXPORT_FIELDS,],)
            .orderBy("created_at", "desc",)
            .limit(AUDIT_EXPORT_LIMIT,);

          if (eventType) { query = query.where("event_type", "=", eventType,); }
          if (userIdFilter) { query = query.where("user_id", "=", userIdFilter,); }
          if (entityType) { query = query.where("entity_type", "=", entityType,); }

          const rows = (await query.execute()).map((row,) => ({
            ...row,
            entity_id: redactExportText(row.entity_id,),
            message: redactExportText(row.message,),
          }));

          if (format === "csv") {
            const lines = [
              AUDIT_EXPORT_FIELDS.map(csvCell,).join(",",),
              ...rows.map((row,) => AUDIT_EXPORT_FIELDS.map((f,) => csvCell(row[f],)).join(",",)),
            ];

            return new Response(lines.join("\n",), {
              headers: {
                "content-type": "text/csv; charset=utf-8",
                "content-disposition": 'attachment; filename="audit-log.csv"',
              },
            },);
          }

          return new Response(jsonStringifyOr(rows, "[]",), {
            headers: {
              "content-type": "application/json; charset=utf-8",
              "content-disposition": 'attachment; filename="audit-log.json"',
            },
          },);
        },);
      }, {
        response: {
          200: t.Any(),
          400: ErrorResponse,
          403: ErrorResponse,
        },
      },)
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

        return jsonResponse(entry,);
      }, {
        params: t.Object({ id: t.String(), },),
        response: {
          200: t.Any(),
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },)
  );
}
