// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Admin-gated bounded transcript search/export routes (read-only, no DB writes). */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  exportTranscripts,
  mergeSearchResults,
  searchImportedRows,
  searchTranscripts,
  type TranscriptSearchResult,
} from "../../integrations/harness/transcripts";
import { requirePermission, } from "../../middleware/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import {
  asSourceKind,
  audit,
  NOT_ENABLED,
  redactLocatorForAudit,
  transcriptsConfig,
} from "./transcripts-import";

const MAX_IMPORTED_ROWS = 500;

function errorStatus(error: unknown,): 400 | 503 {
  return String(error,).includes("disabled",) ? 503 : 400;
}

function errorResponse(error: unknown,): Response {
  const status = errorStatus(error,);
  return jsonError({
    message: String(error,),
    status,
    code: status === HttpStatus.ServiceUnavailable ? ErrorCode.ServiceUnavailable : ErrorCode.BadRequest,
  },);
}

/** Build the transcript search/export sub-plugin (self-guarded `admin.system`). */
export function harnessTranscriptSearchRoutes(
  { database, }: { database: Kysely<DB> },
  prefix = "/api/v1",
) {
  const guard = requirePermission("admin.system",);
  const denied = { 403: ErrorResponse, } as const;

  return new Elysia({ name: "harness-transcript-search", },)
    .guard({ beforeHandle: guard, }, (app,) =>
      app
        .post(`${prefix}/harness/transcripts/search`, async (ctx,) => {
          const cfg = transcriptsConfig();
          if (!cfg?.enabled) { return jsonError(NOT_ENABLED,); }
          const body = ctx.body as {
            source?: string;
            sessionId?: string;
            query?: string;
            limit?: number;
            scope?: string;
            caseSensitive?: boolean;
          };

          const scope = body.scope ?? "sources";
          if (scope !== "sources" && scope !== "imported" && scope !== "all") {
            return jsonError({
              message: "scope must be sources, imported or all",
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          const query = typeof body.query === "string" ? body.query.trim() : "";
          if (!query || query.length > 200) {
            return jsonError({
              message: "query is required (max 200 chars)",
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          const kind = body.source !== undefined && body.source !== "" ? asSourceKind(body.source,) : null;
          if (body.source !== undefined && body.source !== "" && !kind) {
            return jsonError({
              message: "invalid source kind",
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          const limit = Math.max(1, Math.min(100, Math.floor(Number(body.limit ?? 20,) || 20,),),);
          const params = {
            source: kind ?? undefined,
            sessionId: body.sessionId?.trim() || undefined,
            query,
            limit,
            caseSensitive: body.caseSensitive === true,
          };

          try {
            let result: TranscriptSearchResult;
            const importedSearch = async () => {
              const rows = await database
                .selectFrom("harness_external_transcripts",)
                .select(["source_kind", "source_locator_hash", "source_session_id", "normalized_json",],)
                .orderBy("imported_at", "desc",)
                .limit(MAX_IMPORTED_ROWS,)
                .execute();

              return searchImportedRows(rows as never, params,);
            };

            if (scope === "sources") {
              result = await searchTranscripts(cfg as never, params,);
            } else if (scope === "imported") {
              result = await importedSearch();
            } else {
              const sourceResult = await searchTranscripts(cfg as never, params,);
              result = mergeSearchResults(sourceResult, await importedSearch(), limit,);
            }

            audit("search", ctx as { userId?: string }, {
              source: kind ?? "all",
              scope,
              count: result.results.length,
              total: result.total,
              limit: result.limit,
            },);

            return jsonResponse({ search: result, },);
          } catch (error) {
            return errorResponse(error,);
          }
        }, {
          body: t.Object({
            query: t.String(),
            source: t.Optional(t.String(),),
            sessionId: t.Optional(t.String(),),
            scope: t.Optional(t.String(),),
            limit: t.Optional(t.Number(),),
            caseSensitive: t.Optional(t.Boolean(),),
          },),
          response: { 200: t.Any(), 400: ErrorResponse, ...denied, 422: ErrorResponse, 503: ErrorResponse, },
        },)
        .post(`${prefix}/harness/transcripts/export`, async (ctx,) => {
          const cfg = transcriptsConfig();
          if (!cfg?.enabled) { return jsonError(NOT_ENABLED,); }
          const body = ctx.body as {
            source?: string;
            locator?: string;
            sessionId?: string;
            format?: string;
            includeChildren?: boolean;
          };

          const kind = asSourceKind(body.source,);
          if (!kind) {
            return jsonError({
              message: "invalid or missing source kind",
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          const hasLocator = typeof body.locator === "string" && body.locator !== "";
          const hasSession = typeof body.sessionId === "string" && body.sessionId !== "";
          if (!hasLocator && !hasSession) {
            return jsonError({
              message: "locator or sessionId is required",
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          const format = body.format ?? "jsonl";
          if (format !== "jsonl" && format !== "markdown") {
            return jsonError({
              message: "format must be jsonl or markdown",
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          try {
            const result = await exportTranscripts(cfg as never, {
              source: kind,
              locator: hasLocator ? body.locator : undefined,
              sessionId: hasSession ? body.sessionId : undefined,
              format,
              includeChildren: body.includeChildren === true,
            },);

            audit("export", ctx as { userId?: string }, {
              source: kind,
              kind: format,
              locatorHash: redactLocatorForAudit(body.locator ?? body.sessionId ?? "",),
              count: result.sessions.length,
              bytes: result.bytes,
              truncated: result.truncated,
            },);

            return jsonResponse({ export: result, },);
          } catch (error) {
            return errorResponse(error,);
          }
        }, {
          body: t.Object({
            source: t.String(),
            locator: t.Optional(t.String(),),
            sessionId: t.Optional(t.String(),),
            format: t.Optional(t.String(),),
            includeChildren: t.Optional(t.Boolean(),),
          },),
          response: { 200: t.Any(), 400: ErrorResponse, ...denied, 422: ErrorResponse, 503: ErrorResponse, },
        },),);
}
