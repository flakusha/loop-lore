// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Telemetry Routes
 *
 * Frontend event ingestion plus admin analytics dashboard.
 *
 * Privacy posture (BUG-telemetry-errors-leaks-raw-event-data):
 *   - Ingest accepts ONLY the typed `TelemetryEventBody` union. The body
 *     has no `sessionId` / `userId` / `chatId` keys — those are
 *     server-derived from the request context.
 *   - `event_data` is byte-capped at `TELEMETRY_EVENT_DATA_MAX_BYTES`
 *     (8 KiB) in the service layer; oversize events are dropped.
 *   - `GET /api/telemetry/analytics/errors` returns ONLY the narrowed
 *     projection (`event_type`, `source`, `created_at`, `occurrences`).
 *     `event_data`, `user_id`, `chat_id`, `session_id` are no longer in
 *     the wire shape.
 *   - Analytics responses are restricted to `source = 'server'`.
 *
 * `occurrences` is derived via GROUP BY (SQLite has no window functions
 * in the Bun-bundled driver).
 */
import { Elysia, t, } from "elysia";
import { sql, } from "kysely";
import type { Config, } from "../config/schema";
import {
  createRateLimiter,
  type RateLimiter,
  rateLimitHeaders,
} from "../middleware/rate-limit";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, parsePaginationParams, } from "../routes/http-utils";
import { type HandlerOpts, requestAuth, } from "./http-utils/handler-context";

import {
  isFrontendTelemetryEnabled,
  isTelemetryEnabled,
  record,
} from "../telemetry/service";
import { can, } from "../users/permissions";
import {
  ErrorResponse,
  SuccessResponse,
  TelemetryAnalyticsErrorsRow,
  TelemetryEventBody,
} from "../validation/schemas";
import { getClientIp, } from "./auth/shared";
import { llmUsageRoutes, } from "./telemetry-llm-usage";
import { purgeTelemetryEvents, } from "./telemetry-purge";

interface HandleOpts extends HandlerOpts {
  /** Server config; when omitted (tests) the IP key falls back to peer-only. */
  config?: Config;
  /** Test seam: override the per-IP event limiter (defaults to a fresh one). */
  eventRateLimiter?: RateLimiter;
}

/**
 * Per-IP sliding-window budget for POST /telemetry/event
 * (BUG-harden-telemetry-gate-or-rate-limit-anonymous-post-api-v1-te):
 * the endpoint is reachable without auth (solo-mode pre-auth beacons) and
 * CSRF-exempt, so the only thing bounding an anonymous flood used to be the
 * 8 KiB event_data cap — row growth was unbounded. 30/min per IP leaves a
 * legit page-session far enough above headroom to never see a 429.
 */
const EVENT_RATE_LIMIT = { windowMs: 60_000, maxRequests: 30, } as const;

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function telemetryRoutes(
  { database, config, eventRateLimiter, }: HandleOpts,
  prefix = "/api",
): Elysia {
  // Per-mount instance (same default-overridable-seam shape as
  // integrationsSurface) so tests get independent budgets; the production
  // surface mounts this plugin exactly once.
  const eventLimiter = eventRateLimiter ?? createRateLimiter(EVENT_RATE_LIMIT,);
  // getClientIp only reads config.server?.trustProxy; a missing config
  // (tests) means headers are never trusted — peer IP or "unknown" only.
  const trustConfig = config ?? ({ server: {}, } as Config);

  return new Elysia({ name: "telemetry", },)
    .use(llmUsageRoutes({ database, }, prefix,),)
    .post(`${prefix}/telemetry/event`, async (ctx,) => {
      // Both sinks gate real storage: the event sink (record() no-ops without
      // it) and the frontend sink. Checking both BEFORE the rate limiter keeps
      // a disabled sink from consuming per-IP budget and answering ok.
      if (!isFrontendTelemetryEnabled()) {
        return jsonResponse({ ok: true, dropped: "frontend telemetry disabled", },);
      }

      if (!isTelemetryEnabled()) {
        return jsonResponse({ ok: true, dropped: "telemetry disabled", },);
      }

      // Per-IP gate BEFORE record(): anonymous flood stops growing
      // telemetry_events here instead of after the insert.
      const ip = getClientIp(
        ctx.request as Request,
        trustConfig,
        ctx.server?.requestIP(ctx.request as Request,)?.address ?? null,
      );

      const limit = eventLimiter.consume(ip,);
      if (!limit.allowed) {
        return new Response(null, {
          status: HttpStatus.TooManyRequests,
          // Retry-After = seconds until the oldest in-window hit ages out
          // (same convention as the auth rateLimitResponse responses).
          headers: rateLimitHeaders(limit, limit.resetSec,),
        },);
      }

      const auth = requestAuth(ctx,);
      await record(database, {
        eventType: ctx.body.type,
        sessionId: auth.sessionId,
        userId: auth.userId,
        chatId: (ctx as { chatId?: string | null }).chatId ?? null,
        data: ctx.body.data ?? {},
        source: "frontend",
      },);

      return jsonResponse({ ok: true, },);
    }, {
      body: TelemetryEventBody,
      response: { 200: SuccessResponse, 400: ErrorResponse, 401: ErrorResponse, 429: ErrorResponse, },
      detail: {
        summary: "Record telemetry event",
        description: "Record a frontend telemetry event (requires telemetry to be enabled).",
        tags: ["Telemetry",],
      },
    },)
    .get(`${prefix}/telemetry/analytics/summary`, async (ctx,) => {
      if (!can(requestAuth(ctx,).userRole, "admin.system",)) {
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

      const row = await database
        .selectFrom("telemetry_events",)
        .select((eb,) => [
          eb.fn.count<number>("id",).as("total",),
          eb.fn.count<number>("session_id",).distinct().as("distinct_sessions",),
          eb.fn.count<number>("user_id",).distinct().as("distinct_users",),
        ])
        .where("source", "=", "server",)
        .executeTakeFirst();

      return jsonResponse({
        total: row?.total ?? 0,
        distinct_sessions: row?.distinct_sessions ?? 0,
        distinct_users: row?.distinct_users ?? 0,
      },);
    }, {
      response: { 200: SuccessResponse, 401: ErrorResponse, 404: ErrorResponse, },
      detail: {
        summary: "Get summary analytics",
        description: "Get total telemetry events count (server-only). Admin only.",
        tags: ["Telemetry", "Analytics",],
      },
    },)
    .get(`${prefix}/telemetry/analytics/models`, async (ctx,) => {
      if (!can(requestAuth(ctx,).userRole, "admin.system",)) {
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

      const rows = await database
        .selectFrom("telemetry_events",)
        .select(["event_type",],)
        .select((eb,) => eb.fn.count<number>("id",).as("count",))
        .where("event_type", "like", "generation.%",)
        .where("source", "=", "server",)
        .groupBy("event_type",)
        .execute();

      return jsonResponse(rows,);
    }, {
      response: { 200: SuccessResponse, 401: ErrorResponse, 404: ErrorResponse, },
      detail: {
        summary: "Get model analytics",
        description: "Get generation event counts by type (started, completed, failed). Admin only.",
        tags: ["Telemetry", "Analytics",],
      },
    },)
    .get(`${prefix}/telemetry/analytics/errors`, async (ctx,) => {
      if (!can(requestAuth(ctx,).userRole, "admin.system",)) {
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

      const rows = await database
        .selectFrom("telemetry_events",)
        .select(["event_type", "source", "created_at",],)
        .select((eb,) => eb.fn.count<number>("id",).as("occurrences",))
        .where("event_type", "like", "%failed%",)
        .where("source", "=", "server",)
        .groupBy("event_type",)
        .groupBy("source",)
        .groupBy("created_at",)
        .orderBy("created_at", "desc",)
        .limit(50,)
        .execute();

      return jsonResponse(rows,);
    }, {
      response: { 200: t.Array(TelemetryAnalyticsErrorsRow,), 401: ErrorResponse, 404: ErrorResponse, },
      detail: {
        summary: "Get error analytics",
        description: "Get recent failed telemetry events (narrow projection, server-only). Admin only.",
        tags: ["Telemetry", "Analytics",],
      },
    },)
    .get(`${prefix}/telemetry/analytics/daily`, async (ctx,) => {
      if (!can(requestAuth(ctx,).userRole, "admin.system",)) {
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

      const pagination = parsePaginationParams({ size: ctx.query.limit, }, { defaultPageSize: 7, },);
      if (pagination instanceof Response) { return pagination; }
      const limit = pagination.pageSize;
      const rows = await database
        .selectFrom("telemetry_events",)
        .select((eb,) => [
          sql<string>`substr(${eb.ref("telemetry_events.created_at",)}, 1, 10)`.as("date",),
        ])
        .select((eb,) => eb.fn.count<number>("id",).as("count",))
        .select((eb,) => eb.fn.count<number>("user_id",).distinct().as("active_users",))
        .where("source", "=", "server",)
        .groupBy("date",)
        .orderBy("date", "desc",)
        .limit(limit,)
        .execute();

      return jsonResponse(rows,);
    }, {
      response: { 200: SuccessResponse, 400: ErrorResponse, 401: ErrorResponse, 404: ErrorResponse, },
      detail: {
        summary: "Get daily analytics",
        description: "Get telemetry event counts grouped by day. Admin only.",
        tags: ["Telemetry", "Analytics",],
      },
    },)
    .delete(`${prefix}/telemetry/analytics/purge`, async (ctx,) =>
      // BUG-telemetry-purge-unbounded-days — handler lives in ./telemetry-purge
      purgeTelemetryEvents(database, ctx,), {
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Purge old telemetry",
        description:
          "Delete telemetry events older than the retention period (clamped 1..365 days). Requires ?confirm=PURGE. Admin only.",
        tags: ["Telemetry", "Analytics",],
      },
    },);
}
