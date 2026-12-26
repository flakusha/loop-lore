// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { can, } from "../../users/permissions";
import { jsonStringifyOr, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import {
  ErrorCode,
  extractAuth,
  HttpStatus,
  jsonError,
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
 */
export function auditExportRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return (
    new Elysia({ name: "admin-audit-export", },)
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
          const canSeeNsfw = can(userRole, "admin.audit.nsfw",);
          if (eventType?.startsWith("nsfw.gate.",) && !canSeeNsfw) {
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
          if (!canSeeNsfw) {
            query = query.where((eb,) =>
              eb.or([
                eb("event_type", "is", null,),
                eb("event_type", "not like", "nsfw.gate.%",),
              ],)
            );
          }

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
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
  );
}
