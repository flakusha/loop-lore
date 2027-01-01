// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// Cohesive route module: source listing, confinement and import audit share one request flow.

/** Admin-gated external transcript preview/import routes (read-only preview, explicit import). */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  type ExternalTranscriptSourceKind,
  getTranscriptAdapter,
  listSessionsForSourceDetailed,
  previewByLocator,
} from "../../integrations/harness/transcripts";
import { requirePermission, } from "../../middleware/permissions";
import { parseIntOr, } from "../../utils/parse-number";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import {
  asSourceKind,
  audit,
  harnessTranscriptImportRoutes,
  NOT_ENABLED,
  redactLocatorForAudit,
  redactPath,
  sanitizePreviewForResponse,
  transcriptsConfig,
} from "./transcripts-import";
import { harnessTranscriptSearchRoutes, } from "./transcripts-search";

export function harnessTranscriptRoutes(
  { database, }: { database: Kysely<DB> },
  prefix = "/api/v1",
) {
  const guard = requirePermission("admin.system",);
  const denied = { 403: ErrorResponse, } as const;

  return new Elysia({ name: "harness-transcripts", },)
    .guard({ beforeHandle: guard, }, (app,) =>
      app
        .get(`${prefix}/harness/transcripts/sources`, (ctx,) => {
          const cfg = transcriptsConfig();
          if (!cfg?.enabled) { return jsonError(NOT_ENABLED,); }
          const sources = (cfg.sources ?? []).map((s,) => ({
            kind: s.kind,
            enabled: s.enabled,
            rootCount: Array.isArray(s.roots,) ? s.roots.length : 0,
            available: s.enabled && !!getTranscriptAdapter(s.kind as ExternalTranscriptSourceKind,),
          }));

          audit("sources", ctx as { userId?: string }, { sourceCount: sources.length, },);
          return jsonResponse({ enabled: true, sources, },);
        }, { response: { 200: t.Any(), ...denied, 503: ErrorResponse, }, },)
        .get(`${prefix}/harness/transcripts/sessions`, async (ctx,) => {
          const cfg = transcriptsConfig();
          if (!cfg?.enabled) { return jsonError(NOT_ENABLED,); }
          const query = ctx.query as { source?: string; limit?: string; cursor?: string };
          const kind = asSourceKind(query.source,);
          if (!kind) {
            return jsonError({
              message: "invalid or missing source kind",
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          try {
            const report = await listSessionsForSourceDetailed(cfg as never, kind, {
              limit: parseIntOr(query.limit ?? "", 50,),
              cursor: query.cursor,
            },);

            audit("sessions.list", ctx as { userId?: string }, {
              source: kind,
              count: report.sessions.length,
              sidecars: report.sidecarCount,
            },);

            return jsonResponse({
              source: kind,
              sessions: report.sessions.map((r,) => ({
                locatorHash: r.locatorHash,
                locator: r.locator,
                sessionId: r.sessionId,
                label: redactPath(r.label,),
                parentSession: redactPath(r.parentSession,),
                parentSessionId: r.parentSessionId,
                forkTrigger: r.forkTrigger,
                workspacePath: redactPath(r.workspacePath,),
                startedAt: r.startedAt,
                updatedAt: r.updatedAt,
                sizeBytes: r.sizeBytes,
                mtimeMs: r.mtimeMs,
                format: r.format,
              })),
              sidecars: report.sidecars,
              sidecarCount: report.sidecarCount,
              scanned: report.scanned,
              truncated: report.truncated,
            },);
          } catch (error) {
            return jsonError({ message: String(error,), status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
          }
        }, {
          query: t.Object({
            source: t.Optional(t.String(),),
            limit: t.Optional(t.String(),),
            cursor: t.Optional(t.String(),),
          },),
          response: { 200: t.Any(), 400: ErrorResponse, ...denied, 422: ErrorResponse, 503: ErrorResponse, },
        },)
        .post(`${prefix}/harness/transcripts/preview`, async (ctx,) => {
          const cfg = transcriptsConfig();
          if (!cfg?.enabled) { return jsonError(NOT_ENABLED,); }
          const body = ctx.body as { source?: string; locator?: string; sessionId?: string };
          const kind = asSourceKind(body.source,);
          if (!kind || typeof body.locator !== "string" || !body.locator) {
            return jsonError({
              message: "source and locator are required",
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          try {
            const preview = sanitizePreviewForResponse(
              await previewByLocator(cfg as never, kind, body.locator, body.sessionId,),
            );

            audit("preview", ctx as { userId?: string }, {
              source: kind,
              locatorHash: redactLocatorForAudit(body.locator,),
              sessionId: body.sessionId ?? null,
              turns: preview.turns.length,
            },);

            return jsonResponse({ preview, },); // NO DB write
          } catch (error) {
            const message = String(error,);
            const status = message.includes("disabled",) ? HttpStatus.ServiceUnavailable : HttpStatus.BadRequest;
            return jsonError({
              message,
              status,
              code: status === HttpStatus.ServiceUnavailable ? ErrorCode.ServiceUnavailable : ErrorCode.BadRequest,
            },);
          }
        }, {
          body: t.Object({ source: t.String(), locator: t.String(), sessionId: t.Optional(t.String(),), },),
          response: { 200: t.Any(), 400: ErrorResponse, ...denied, 422: ErrorResponse, 503: ErrorResponse, },
        },),)
    .use(harnessTranscriptImportRoutes({ database, }, prefix,),)
    .use(harnessTranscriptSearchRoutes({ database, }, prefix,),);
}
