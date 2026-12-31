// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 393
// Cohesive admin grading route surface; every endpoint shares one bounded-read posture.

/**
 * Admin-only shadow-grading read surface.
 *
 * GET /admin/grading/characteristics — bounded, aggregate characteristic rows
 * GET /admin/grading/runs            — bounded grading-run summaries
 * GET /admin/grading/decisions       — verdict counts derived from the catalog
 *
 * Posture copied from `telemetry-llm-usage.ts`: `admin.system`, default-24h
 * `since` clamped to 7d, bounded scan + response cap, allowlisted fields only.
 * The catalog stores no prompts or chat ids; tag/evidence JSON is reduced to
 * counts. A missing metric is `null` / `"unknown"`, never zero.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { type AliasEntry, approveAlias, identityKey, } from "../../models/free-to-paid-alias";
import { asError, jsonParseOr, } from "../../utils";
import { toDate, } from "../../utils/date";
import { toNumberOr, } from "../../utils/parse-number";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonResponse,
  requirePermissionUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { parseSinceWindow, } from "../telemetry-llm-usage";
import { gradingNsfwRoutes, } from "./grading-nsfw";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const SCAN_CAP = 5000;
const MAX_DECISIONS = 100;

const ALIAS_FIELD = "^[A-Za-z0-9._:/@-]{1,128}$";
const AliasIdentityBody = t.Object({
  provider: t.String({ pattern: ALIAS_FIELD, },),
  model: t.String({ pattern: ALIAS_FIELD, },),
  flavor: t.String({ pattern: ALIAS_FIELD, },),
  profile: t.String({ pattern: ALIAS_FIELD, },),
},);

const AliasApprovalBody = t.Object({
  from: AliasIdentityBody,
  to: AliasIdentityBody,
  targetCost: t.Literal("paid",),
  evidenceUrl: t.String({
    maxLength: 512,
    pattern: "^https:\\/\\/[A-Za-z0-9.-]+(?::\\d{2,5})?(?:\\/[^\\s]*)?$",
  },),
  observedAt: t.String({ format: "date-time", },),
  optIn: t.Literal("opted-in",),
  tosAck: t.Literal("acknowledged",),
  cap: t.Object({
    kind: t.Literal("bounded",),
    limitUsd: t.Number({ minimum: 0.01, },),
    spentUsd: t.Number({ minimum: 0, },),
  },),
},);

/** Request surface read by the handlers (no `any`). */
export interface GradingCtx {
  userId?: string | null;
  userRole?: string | null;
  t?: { (key: string,): string };
  query?: { since?: string; limit?: string };
}

/** Approval POST adds the typed body to the standard admin request surface. */
interface GradingAliasCtx extends GradingCtx {
  body: AliasEntry;
}

/** Counts parsed from `grading_runs.stats_json`; absent counts stay null. */
interface RunStats {
  observations: number | null;
  skipped: number | null;
  groups: number | null;
  characteristics: number | null;
}

interface DecisionRow {
  provider: string;
  model: string;
  decision: string;
  characteristics: number;
  avgConfidence: number | null;
  sampleCount: number | null;
}

interface DecisionAcc extends DecisionRow {
  confidenceSum: number;
  confidenceRows: number;
  sampleSum: number;
  sampleRows: number;
}

/** @param raw - raw `limit` query value */
function parseLimit(raw: string | undefined,): number | null {
  if (raw === undefined) { return DEFAULT_LIMIT; }
  if (!/^\d+$/.test(raw,)) { return null; }
  const n = toNumberOr(raw, Number.NaN,);
  if (!Number.isFinite(n,) || n < 1) { return null; }
  return Math.min(n, MAX_LIMIT,);
}

/** @param value - nullable numeric column */
function count(value: number | null,): number | null {
  return typeof value === "number" && Number.isFinite(value,) ? value : null;
}

/** @param value - DB label that may be empty */
function label(value: string | null,): string {
  return typeof value === "string" && value.length > 0 ? value : "unknown";
}

/** @param raw - JSON-encoded tag/ref array */
function refCount(raw: string | null,): number | null {
  if (raw === null) { return null; }
  const parsed = jsonParseOr<unknown>(raw, null,);
  return Array.isArray(parsed,) ? parsed.length : null;
}

/** @param ctx - request surface; @returns admin user id or the denial response */
function adminGuard(ctx: GradingCtx,): string | Response {
  return requirePermissionUserId(requestAuth(ctx,), "admin.system",);
}

/** @param ctx - request surface; @param message - invalid-window fallback text */
function badWindow(ctx: GradingCtx, message: string,): Response {
  return jsonError({
    message: requestAuth(ctx,).t?.("admin.invalidSince",) ?? message,
    status: HttpStatus.BadRequest,
    code: ErrorCode.BadRequest,
  },);
}

/** @param ctx - request surface; @param message - invalid-window fallback text */
function parseWindow(ctx: GradingCtx, message: string,): { sinceIso: string; limit: number } | Response {
  const sinceMs = parseSinceWindow(ctx.query?.since,);
  const limit = parseLimit(ctx.query?.limit,);
  if (sinceMs === null || limit === null) { return badWindow(ctx, message,); }
  return { sinceIso: toDate(sinceMs,).toISOString(), limit, };
}

/**
 * @param opts - database handle
 * @param prefix - route prefix (`/api` in production)
 * @returns the Elysia plugin with the three grading read endpoints
 */
export function gradingRoutes(
  opts: { database: Kysely<DB> },
  prefix = "/api",
): Elysia {
  return new Elysia({ name: "admin-grading", },)
    .get(`${prefix}/admin/grading/characteristics`, async (ctx: GradingCtx,) => {
      const userId = adminGuard(ctx,);
      if (typeof userId !== "string") { return userId; }

      const range = parseWindow(ctx, "Invalid `since` / `limit` parameter (max 7d window)",);
      if (range instanceof Response) { return range; }
      const { sinceIso, limit, } = range;
      const found = await opts.database
        .selectFrom("model_characteristics",)
        .select([
          "provider",
          "model",
          "profile",
          "tier",
          "task_type",
          "surface",
          "context_band",
          "verdict",
          "confidence",
          "sample_count",
          "quality_score",
          "error_rate",
          "latency_p50_ms",
          "latency_p95_ms",
          "cost_per_1k_observed",
          "use_scenario_tags_json",
          "pitfall_tags_json",
          "evidence_refs_json",
          "window_start",
          "window_end",
          "last_graded_at",
          "rubric_version",
          "source",
        ],)
        .where("window_end", ">=", sinceIso,)
        .orderBy("window_end", "desc",)
        .limit(limit + 1,)
        .execute();

      const truncated = found.length > limit;
      const page = truncated ? found.slice(0, limit,) : found;
      const rows = page.map((r,) => ({
        provider: label(r.provider,),
        model: label(r.model,),
        profile: label(r.profile,),
        tier: label(r.tier,),
        taskType: label(r.task_type,),
        surface: label(r.surface,),
        contextBand: label(r.context_band,),
        verdict: label(r.verdict,),
        confidence: count(r.confidence,),
        sampleCount: count(r.sample_count,),
        qualityScore: count(r.quality_score,),
        errorRate: count(r.error_rate,),
        latencyP50Ms: count(r.latency_p50_ms,),
        latencyP95Ms: count(r.latency_p95_ms,),
        costPer1kObserved: count(r.cost_per_1k_observed,),
        scenarioTags: refCount(r.use_scenario_tags_json,),
        pitfallTags: refCount(r.pitfall_tags_json,),
        evidenceRefs: refCount(r.evidence_refs_json,),
        windowStart: r.window_start,
        windowEnd: r.window_end,
        lastGradedAt: label(r.last_graded_at,),
        rubricVersion: label(r.rubric_version,),
        source: label(r.source,),
      }));

      return jsonResponse({
        rows,
        totalRows: rows.length,
        truncated,
        sinceIso,
        untilIso: new Date().toISOString(),
      },);
    }, {
      query: t.Object({ since: t.Optional(t.String(),), limit: t.Optional(t.String(),), },),
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Get shadow-grading characteristics",
        description: "Bounded aggregate-only model characteristics. Admin only.",
        tags: ["Admin", "Grading",],
      },
    },)
    .get(`${prefix}/admin/grading/runs`, async (ctx: GradingCtx,) => {
      const userId = adminGuard(ctx,);
      if (typeof userId !== "string") { return userId; }

      const range = parseWindow(ctx, "Invalid `since` / `limit` parameter (max 7d window)",);
      if (range instanceof Response) { return range; }
      const { sinceIso, limit, } = range;
      const found = await opts.database
        .selectFrom("grading_runs",)
        .select([
          "kind",
          "status",
          "rubric_version",
          "source_cursor_from",
          "source_cursor_to",
          "started_at",
          "finished_at",
          "stats_json",
        ],)
        .where("started_at", ">=", sinceIso,)
        .orderBy("started_at", "desc",)
        .limit(limit + 1,)
        .execute();

      const truncated = found.length > limit;
      const page = truncated ? found.slice(0, limit,) : found;
      const rows = page.map((r,) => {
        const raw = jsonParseOr<Partial<RunStats>>(r.stats_json ?? "{}", {},);
        const stats: RunStats = {
          observations: count(raw.observations ?? null,),
          skipped: count(raw.skipped ?? null,),
          groups: count(raw.groups ?? null,),
          characteristics: count(raw.characteristics ?? null,),
        };

        return {
          kind: label(r.kind,),
          status: label(r.status,),
          rubricVersion: label(r.rubric_version,),
          windowStart: label(r.source_cursor_from,),
          windowEnd: label(r.source_cursor_to,),
          startedAt: r.started_at,
          finishedAt: label(r.finished_at,),
          stats,
        };
      },);

      return jsonResponse({
        rows,
        totalRows: rows.length,
        truncated,
        sinceIso,
        untilIso: new Date().toISOString(),
      },);
    }, {
      query: t.Object({ since: t.Optional(t.String(),), limit: t.Optional(t.String(),), },),
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Get shadow-grading runs",
        description: "Bounded grading-run summaries with count-only stats. Admin only.",
        tags: ["Admin", "Grading",],
      },
    },)
    .get(`${prefix}/admin/grading/decisions`, async (ctx: GradingCtx,) => {
      const userId = adminGuard(ctx,);
      if (typeof userId !== "string") { return userId; }

      const sinceMs = parseSinceWindow(ctx.query?.since,);
      if (sinceMs === null) { return badWindow(ctx, "Invalid `since` parameter (max 7d window)",); }
      const sinceIso = toDate(sinceMs,).toISOString();
      const found = await opts.database
        .selectFrom("model_characteristics",)
        .select(["provider", "model", "verdict", "confidence", "sample_count",],)
        .where("window_end", ">=", sinceIso,)
        .orderBy("window_end", "desc",)
        .limit(SCAN_CAP + 1,)
        .execute();

      const usable = found.length > SCAN_CAP ? found.slice(0, SCAN_CAP,) : found;
      let truncated = found.length > SCAN_CAP;
      let droppedRows = Math.max(found.length - usable.length, 0,);
      const acc = new Map<string, DecisionAcc>();
      for (const row of usable) {
        const confidence = count(row.confidence,);
        const samples = count(row.sample_count,);
        // No confidence or no samples means no decision — never a zero-score verdict.
        const decision = confidence !== null && confidence > 0 && samples !== null && samples > 0
          ? label(row.verdict,)
          : "unknown";

        const key = `${label(row.provider,)}\u0000${label(row.model,)}\u0000${decision}`;
        let a = acc.get(key,);
        if (!a) {
          if (acc.size >= MAX_DECISIONS) {
            truncated = true;
            droppedRows++;
            continue;
          }

          a = {
            provider: label(row.provider,),
            model: label(row.model,),
            decision,
            characteristics: 0,
            avgConfidence: null,
            sampleCount: null,
            confidenceSum: 0,
            confidenceRows: 0,
            sampleSum: 0,
            sampleRows: 0,
          };

          acc.set(key, a,);
        }

        a.characteristics++;
        if (confidence !== null) {
          a.confidenceSum += confidence;
          a.confidenceRows++;
        }

        if (samples !== null) {
          a.sampleSum += samples;
          a.sampleRows++;
        }
      }

      const rows: DecisionRow[] = [];
      for (const a of acc.values()) {
        a.avgConfidence = a.confidenceRows > 0
          ? Math.round(a.confidenceSum / a.confidenceRows * 1000,) / 1000
          : null;

        a.sampleCount = a.sampleRows > 0 ? a.sampleSum : null;
        const { confidenceSum: _c, confidenceRows: _cr, sampleSum: _s, sampleRows: _sr, ...rest } = a;
        rows.push(rest,);
      }

      rows.sort((x, y,) =>
        y.characteristics - x.characteristics ||
        x.provider.localeCompare(y.provider,) ||
        x.model.localeCompare(y.model,)
      );

      return jsonResponse({
        rows,
        totalRows: rows.length,
        scanned: usable.length,
        truncated,
        droppedRows,
        sinceIso,
        untilIso: new Date().toISOString(),
      },);
    }, {
      query: t.Object({ since: t.Optional(t.String(),), },),
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Get grading decisions",
        description:
          "Verdict counts derived from model_characteristics. Missing confidence is unknown, never zero. Admin only.",
        tags: ["Admin", "Grading",],
      },
    },)
    .use(gradingNsfwRoutes(opts, prefix,),)
    .post(`${prefix}/admin/grading/aliases`, async (ctx: GradingAliasCtx,) => {
      const userId = adminGuard(ctx,);
      if (typeof userId !== "string") { return userId; }

      try {
        await approveAlias(opts.database, { entry: ctx.body, approvedBy: userId, },);
      } catch (error) {
        if (asError(error,).message !== "Invalid alias approval") { throw error; }
        return jsonError({
          message: "Invalid alias approval",
          status: HttpStatus.BadRequest,
          code: ErrorCode.BadRequest,
        },);
      }

      // Only the stable source identity key goes back — never the entry body.
      return jsonResponse({ identityKey: identityKey(ctx.body.from,), },);
    }, {
      body: AliasApprovalBody,
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Approve a free-to-paid model alias",
        description:
          "Stores one admin-approved alias and appends its audit record atomically. Admin only; no credentials are echoed.",
        tags: ["Admin", "Grading",],
      },
    },);
}
