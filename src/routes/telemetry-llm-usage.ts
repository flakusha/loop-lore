// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin LLM usage rollup — `GET /api/telemetry/analytics/llm-usage`.
 *
 * Per-model × per-provider execution rollup over `telemetry_events`
 * (`generation.completed` / `generation.failed`, server source only),
 * mounted from `telemetryRoutes` next to the other `/analytics/*` cuts.
 * Posture copied verbatim from `src/routes/admin/aux-telemetry.ts`:
 * `admin.system` gate, default-24h `since` window clamped to 7d
 * (longer windows rejected), bounded scan + response cap, aggregate-only
 * rows — no `event_data` / `user_id` / `chat_id` / `session_id` on the wire.
 *
 * Token and latency sums count only the events that actually report them
 * (`tokenEvents` / `latencyEvents`), so missing usage is never counted as
 * zero. Cost attribution depends on the pricing registry (sibling ticket,
 * unlanded) — every row carries `costStatus: "missing"`.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { isTelemetryEnabled, } from "../telemetry/service";
import { can, } from "../users/permissions";
import { jsonParseOr, } from "../utils";
import { parseExpiryMs, toDate, } from "../utils/date";
import { ErrorResponse, } from "./../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "./http-utils";
import { requestAuth, } from "./http-utils/handler-context";

const MAX_GROUPS = 100;
const SCAN_CAP = 5000;
const DEFAULT_SINCE_MS = 24 * 60 * 60 * 1000;
const MAX_SINCE_MS = 7 * 24 * 60 * 60 * 1000;

/** The request context surface the handler reads (no `any`). */
interface UsageCtx {
  userRole?: string | null;
  t?: { (key: string,): string };
  query?: { since?: string };
}

/** Aggregated (model, provider) execution row — aggregate-only, no PII. */
export interface LlmUsageRow {
  model: string;
  provider: string;
  calls: number;
  successes: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  cacheCreationInputTokens: number;
  /** Events that actually reported the token classes. */
  tokenEvents: number;
  avgLatencyMs: number;
  /** Events that actually reported a latency. */
  latencyEvents: number;
  costStatus: "missing";
}

interface UsageAcc extends LlmUsageRow {
  latencySum: number;
}

/**
 * Parse a `since` query value (epoch-ms digits or duration string) with the
 * aux-telemetry semantics.
 * @param raw raw query value, when present
 * @returns epoch-ms, or null when the value is invalid or beyond the 7d clamp
 */
export function parseSinceWindow(raw: string | undefined,): number | null {
  if (raw === undefined) { return Date.now() - DEFAULT_SINCE_MS; }
  let sinceMs: number | null;
  if (/^\d+$/.test(raw,)) {
    const n = Number(raw,);
    sinceMs = Number.isFinite(n,) ? n : null;
  } else {
    sinceMs = parseExpiryMs(raw,);
  }

  if (sinceMs === null) { return null; }
  if (Date.now() - sinceMs > MAX_SINCE_MS) { return null; }
  return sinceMs;
}

function isNum(v: unknown,): v is number {
  return typeof v === "number" && Number.isFinite(v,);
}

/**
 * @param opts
 * @param prefix
 * @returns the Elysia plugin carrying the llm-usage analytics cut
 */
export function llmUsageRoutes(
  { database, }: { database: Kysely<DB> },
  prefix = "/api",
): Elysia {
  return new Elysia({ name: "telemetry-llm-usage", },)
    .get(`${prefix}/telemetry/analytics/llm-usage`, async (ctx: UsageCtx,) => {
      if (!can(requestAuth(ctx,).userRole ?? null, "admin.system",)) {
        return jsonError({
          message: requestAuth(ctx,).t?.("errors.forbidden",) ?? "Forbidden",
          status: HttpStatus.Forbidden,
          code: ErrorCode.Forbidden,
        },);
      }

      if (!isTelemetryEnabled()) {
        return jsonError({
          message: requestAuth(ctx,).t?.("telemetry.telemetryDisabled",) ?? "Telemetry is disabled",
          status: HttpStatus.NotFound,
        },);
      }

      const sinceMs = parseSinceWindow(ctx.query?.since,);
      if (sinceMs === null) {
        return jsonError({
          message: requestAuth(ctx,).t?.("admin.invalidSince",) ?? "Invalid `since` parameter (max 7d window)",
          status: HttpStatus.BadRequest,
          code: ErrorCode.BadRequest,
        },);
      }

      const sinceIso = toDate(sinceMs,).toISOString();

      const rows = await database
        .selectFrom("telemetry_events",)
        .select(["event_type", "event_data",],)
        .where("event_type", "in", ["generation.completed", "generation.failed",],)
        .where("source", "=", "server",)
        .where("created_at", ">=", sinceIso,)
        .orderBy("created_at", "desc",)
        .limit(SCAN_CAP + 1,)
        .execute();

      const usable = rows.length > SCAN_CAP ? rows.slice(0, SCAN_CAP,) : rows;
      const acc = new Map<string, UsageAcc>();
      let truncated = rows.length > SCAN_CAP;
      let droppedEvents = Math.max(rows.length - usable.length, 0,);
      for (const row of usable) {
        const data = jsonParseOr<Record<string, unknown>>(row.event_data, {},);
        if (!data || typeof data !== "object") { continue; }
        const model = typeof data.model === "string" && data.model.length > 0
          ? data.model
          : "unknown";

        const provider = typeof data.provider === "string" && data.provider.length > 0
          ? data.provider
          : "unknown";

        const key = `${model}\u0000${provider}`;

        let a = acc.get(key,);
        if (!a) {
          if (acc.size >= MAX_GROUPS) {
            truncated = true;
            droppedEvents++;
            continue;
          }

          a = {
            model,
            provider,
            calls: 0,
            successes: 0,
            failures: 0,
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            cachedInputTokens: 0,
            cacheCreationInputTokens: 0,
            tokenEvents: 0,
            avgLatencyMs: 0,
            latencyEvents: 0,
            latencySum: 0,
            costStatus: "missing",
          };

          acc.set(key, a,);
        }

        a.calls++;
        if (row.event_type === "generation.completed") { a.successes++; }
        else { a.failures++; }

        if (isNum(data.promptTokens,) || isNum(data.completionTokens,) || isNum(data.totalTokens,)) {
          a.tokenEvents++;
          if (isNum(data.promptTokens,)) { a.promptTokens += data.promptTokens; }
          if (isNum(data.completionTokens,)) { a.completionTokens += data.completionTokens; }
          if (isNum(data.totalTokens,)) { a.totalTokens += data.totalTokens; }
          if (isNum(data.cachedInputTokens,)) { a.cachedInputTokens += data.cachedInputTokens; }
          if (isNum(data.cacheCreationInputTokens,)) {
            a.cacheCreationInputTokens += data.cacheCreationInputTokens;
          }
        }

        if (isNum(data.latencyMs,)) {
          a.latencySum += data.latencyMs;
          a.latencyEvents++;
        }
      }

      const rollups: LlmUsageRow[] = [];
      for (const a of acc.values()) {
        a.avgLatencyMs = a.latencyEvents > 0
          ? Math.round(a.latencySum / a.latencyEvents,)
          : 0;

        const { latencySum: _latencySum, ...rest } = a;
        rollups.push(rest,);
      }

      rollups.sort((x, y,) => y.calls - x.calls || x.model.localeCompare(y.model,));

      return jsonResponse({
        rollups,
        totalGroups: rollups.length,
        scanned: usable.length,
        truncated,
        droppedEvents,
        sinceIso,
        untilIso: new Date().toISOString(),
      },);
    }, {
      query: t.Object({
        since: t.Optional(t.String(),),
      },),
      response: {
        200: t.Object({
          rollups: t.Array(t.Any(),),
          totalGroups: t.Number(),
          scanned: t.Number(),
          truncated: t.Boolean(),
          droppedEvents: t.Number(),
          sinceIso: t.String(),
          untilIso: t.String(),
        },),
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Get LLM usage rollups",
        description:
          "Per-model × per-provider execution rollup (calls, successes, failures, token sums, average latency) over server-source generation events. Aggregate-only, no PII. Admin only.",
        tags: ["Telemetry", "Analytics",],
      },
    },);
}
