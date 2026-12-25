// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 281
// Cohesive route module: source listing, confinement and import audit share one request flow.

/** Admin-gated external transcript preview/import routes (read-only preview, explicit import). */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { getHarnessTranscriptsSettings, } from "../../integrations/harness/admin-settings";
import {
  type ExternalTranscriptSourceKind,
  getTranscriptAdapter,
  hashContent,
  listSessionsForSource,
  type NormalizedExternalTranscript,
  normalizedTranscriptHash,
  previewByLocator,
  redactText,
} from "../../integrations/harness/transcripts";
import { getChildLogger, } from "../../logger";
import { requirePermission, } from "../../middleware/permissions";
import { safeJsonStringify, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";

const log = getChildLogger("routes.harness-transcripts",);
const REDACT = { redactSecrets: true, redactAbsoluteHomePaths: true, } as const;

const NOT_ENABLED = {
  message: "harness transcripts are disabled",
  status: HttpStatus.ServiceUnavailable,
  code: ErrorCode.ServiceUnavailable,
} as const;

const SOURCE_KINDS = [
  "omp",
  "opencode",
  "agy",
  "aider",
  "cline",
  "openclaw",
  "claude_code",
  "codex",
  "gemini_cli",
  "goose",
  "cursor",
  "kiro",
  "hermes",
  "amp",
  "generic_jsonl",
  "generic_text",
] as const;

function asSourceKind(value: unknown,): ExternalTranscriptSourceKind | null {
  return typeof value === "string" && (SOURCE_KINDS as readonly string[]).includes(value,)
    ? (value as ExternalTranscriptSourceKind)
    : null;
}

function transcriptsConfig() {
  return getHarnessTranscriptsSettings();
}

function audit(action: string, ctx: { userId?: string }, meta: Record<string, unknown>,): void {
  // Audit without raw content/secrets: source kind + locator hash only.
  try {
    log?.info("harness transcript audit", { action, actorId: ctx.userId ?? "admin", ...meta, },);
  } catch {
    // logger may be unavailable in isolated tests
  }
}

function redactLocatorForAudit(locator: string,): string {
  return hashContent(locator,).slice(0, 16,);
}

function redactPath(value: string | undefined,): string | undefined {
  return value ? redactText(value, REDACT,) : value;
}

function sanitizePreviewForPersist(preview: NormalizedExternalTranscript,): NormalizedExternalTranscript {
  return {
    ...preview,
    source: {
      ...preview.source,
      locator: redactText(preview.source.locator, REDACT,),
      workspacePath: redactPath(preview.source.workspacePath,),
    },
  };
}

function sanitizePreviewForResponse(preview: NormalizedExternalTranscript,): NormalizedExternalTranscript {
  // keep locator for admin round-trip; workspace is redacted
  return {
    ...preview,
    source: {
      ...preview.source,
      workspacePath: redactPath(preview.source.workspacePath,),
    },
  };
}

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
            const refs = await listSessionsForSource(cfg as never, kind, {
              limit: parseIntOr(query.limit ?? "", 50,),
              cursor: query.cursor,
            },);

            audit("sessions.list", ctx as { userId?: string }, { source: kind, count: refs.length, },);
            return jsonResponse({
              source: kind,
              sessions: refs.map((r,) => ({
                locatorHash: r.locatorHash,
                locator: r.locator,
                sessionId: r.sessionId,
                workspacePath: redactPath(r.workspacePath,),
                startedAt: r.startedAt,
                updatedAt: r.updatedAt,
                sizeBytes: r.sizeBytes,
                mtimeMs: r.mtimeMs,
                format: r.format,
              })),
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
        },)
        .post(`${prefix}/harness/transcripts/import`, async (ctx,) => {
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
            const preview = sanitizePreviewForPersist(
              await previewByLocator(cfg as never, kind, body.locator, body.sessionId,),
            );

            const contentSha = normalizedTranscriptHash(preview,);
            const existing = await database
              .selectFrom("harness_external_transcripts",)
              .selectAll()
              .where("source_kind", "=", kind,)
              .where("source_locator_hash", "=", preview.source.locatorHash,)
              .where("content_sha256", "=", contentSha,)
              .executeTakeFirst();

            if (existing) {
              audit("import.dedupe", ctx as { userId?: string }, {
                source: kind,
                locatorHash: preview.source.locatorHash,
                contentSha256: contentSha,
                id: (existing as { id: string }).id,
              },);

              return jsonResponse({ imported: existing, deduped: true, },);
            }

            const id = crypto.randomUUID();
            const normalized = safeJsonStringify(preview,);
            if (!normalized.ok) {
              return jsonError({
                message: "failed to serialize transcript",
                status: HttpStatus.InternalServerError,
                code: ErrorCode.ServerError,
              },);
            }

            const row = {
              id,
              source_kind: kind,
              source_locator_hash: preview.source.locatorHash,
              source_session_id: preview.source.sessionId ?? null,
              source_locator: preview.source.locator,
              source_workspace: preview.source.workspacePath ?? null,
              source_mtime_ms: preview.source.mtimeMs ?? null,
              source_size_bytes: preview.source.sizeBytes ?? null,
              format: preview.source.format,
              format_version: 1,
              redaction_mode: "strict",
              content_sha256: contentSha,
              normalized_json: normalized.value,
              status: "imported",
              error: null,
              imported_by: (ctx as { userId?: string }).userId ?? null,
              imported_at: new Date().toISOString(),
            };

            await database.insertInto("harness_external_transcripts",).values(row as never,).execute();
            audit("import", ctx as { userId?: string }, {
              source: kind,
              locatorHash: preview.source.locatorHash,
              contentSha256: contentSha,
              id,
            },);

            return jsonResponse({ imported: row, deduped: false, }, HttpStatus.Created,);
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
          response: {
            200: t.Any(),
            201: t.Any(),
            400: ErrorResponse,
            ...denied,
            422: ErrorResponse,
            500: ErrorResponse,
            503: ErrorResponse,
          },
        },)
        .get(`${prefix}/harness/transcripts/imports/:id`, async (ctx,) => {
          const cfg = transcriptsConfig();
          if (!cfg?.enabled) { return jsonError(NOT_ENABLED,); }
          const { id, } = ctx.params as { id: string };
          const row = await database
            .selectFrom("harness_external_transcripts",)
            .selectAll()
            .where("id", "=", id,)
            .executeTakeFirst();

          if (!row) {
            return jsonError({ message: "import not found", status: HttpStatus.NotFound, code: ErrorCode.NotFound, },);
          }

          return jsonResponse({ imported: row, },);
        }, { response: { 200: t.Any(), 404: ErrorResponse, ...denied, 503: ErrorResponse, }, },),);
}
