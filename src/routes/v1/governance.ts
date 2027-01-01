// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * API governance surface (epic-api-rate-limiting, epic-api-telemetry).
 *
 * governanceGuard: cross-cutting hooks applied to every v1 route —
 * per-user rate limiting (policy chosen by route prefix) and request
 * metrics (status + latency) feeding the Prometheus export.
 * governanceEndpoints: GET /rate-limit/status (self, any user),
 * GET /metrics (Prometheus exposition, admin-only), and the reserved
 * OpenAPI/task stubs (truthful 501).
 */
import { Elysia, t, } from "elysia";
import { governanceRateLimiter, } from "../../api-governance/rate-limiting/instance";
import { policyForRoute, } from "../../api-governance/rate-limiting/policies";
import { metrics, } from "../../api-governance/telemetry/collector";
import { exportOtlp, } from "../../api-governance/telemetry/otlp";
import { renderPrometheus, } from "../../api-governance/telemetry/prometheus";
import { can, } from "../../users/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, requireAuth, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { governanceStubRoutes, } from "./governance-stubs";

/**
 * Collapse id-like path segments so labels stay low-cardinality.
 * @param pathname
 */
function normalizeRoute(pathname: string,): string {
  return pathname
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id",)
    .replace(/\/\d+(?=\/|$)/g, "/:id",);
}

/**
 * Governance before-handle hook: per-user rate limiting by route policy.
 *
 * Standalone so non-barrel surfaces (the legacy plugin-dispatch fallback in
 * `src/server/handler.ts` and the standalone multipart upload route in
 * `src/elysia-app.ts`) apply the IDENTICAL 429 logic as the v1 barrel
 * (BUG-fix-api-apply-governance-deprecation-to-the-api-v1-legacy-fa,
 * BUG-fix-routing-bring-post-api-v1-assets-under-barrel-governance).
 * Self-sufficient: seeds `__governanceStart` when no derive ran.
 * @param enabled - governance enable predicate
 * @returns {function} an Elysia-compatible onBeforeHandle / route `before` hook
 */
type GovernanceCtx = {
  request?: unknown;
  userId?: unknown;
  credentialId?: unknown;
  __governanceStart?: unknown;
  __governanceRateLimited?: unknown;
  response?: unknown;
  [k: string]: unknown;
};

export function governanceBeforeHook(enabled: () => boolean,): (ctx: unknown,) => Response | undefined {
  return (rawCtx,) => {
    const ctx = rawCtx as GovernanceCtx;
    ctx.__governanceStart ??= Date.now();
    if (!enabled()) { return undefined; }
    // Bucket key = PRINCIPAL IDENTITY: integration tokens get their OWN
    // bucket (credential id) so two tokens of one admin never share a
    // budget; user sessions key on their userId exactly as before.
    const rawPrincipal = ctx.credentialId ?? ctx.userId;
    const principal = typeof rawPrincipal === "string" ? rawPrincipal : undefined;
    if (!principal) { return undefined; } // unauthenticated abuse is stopped at the auth endpoints' own limiters
    // Governance hooks receive the raw Elysia context bag; request is always present at runtime.
    const request = ctx.request as Request;
    const url = new URL(request.url,);
    const policy = policyForRoute(url.pathname,);
    const verdict = governanceRateLimiter.consume(`${principal}:${policy.name}`, policy,);
    if (!verdict.allowed) {
      // Count the 429 exactly once here and flag the request so the
      // onAfterHandle telemetry hook skips it (Elysia runs onAfterHandle
      // for beforeHandle-returned responses too).
      ctx.__governanceRateLimited = true;
      metrics.recordRequest(
        normalizeRoute(url.pathname,),
        HttpStatus.TooManyRequests,
        Date.now() - (typeof ctx.__governanceStart === "number" ? ctx.__governanceStart : Date.now()),
      );

      const body = jsonError("Rate limit exceeded", HttpStatus.TooManyRequests, ErrorCode.TooManyRequests,);
      const headers = new Headers(body.headers,);
      headers.set("x-ratelimit-hit", "1",);
      headers.set("ratelimit-limit", String(verdict.limit,),);
      headers.set("ratelimit-remaining", "0",);
      const retryAfterSec = Math.max(1, Math.ceil(verdict.retryAfterSec ?? policy.windowMs / 1000,),);
      headers.set("ratelimit-reset", String(retryAfterSec,),);
      headers.set("retry-after", String(retryAfterSec,),);
      return new Response(body.body, { status: body.status, headers, },);
    }

    return undefined;
  };
}

/**
 * Governance after-handle hook: request metrics (status + latency).
 * Standalone counterpart of {@link governanceBeforeHook}; see there.
 * @param enabled - governance enable predicate
 * @returns {function} an Elysia-compatible onAfterHandle / route `afterHandle` hook
 */
export function governanceAfterHook(enabled: () => boolean,): (ctx: unknown,) => unknown {
  return (rawCtx,) => {
    const ctx = rawCtx as GovernanceCtx;
    if (!enabled()) { return ctx.response; }
    // Governance hooks receive the raw Elysia context bag; request is always present at runtime.
    const request = ctx.request as Request;
    const url = new URL(request.url,);
    const response = ctx.response;
    if (ctx.__governanceRateLimited === true) {
      // Already counted by the 429 branch in onBeforeHandle — counting
      // again would double-report rate-limited traffic.
      return response;
    }

    const status = response instanceof Response ? response.status : HttpStatus.OK;
    const startedAt = typeof ctx.__governanceStart === "number" ? ctx.__governanceStart : Date.now();
    metrics.recordRequest(normalizeRoute(url.pathname,), status, Date.now() - startedAt,);
    return response;
  };
}

/**
 * @param {{ enabled?: () => boolean }} opts
 * @param opts.enabled
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: { readonly __governanceStart: number; }; resolve: {}; schema: {}; standaloneSchema: {}; response: { ...; }; }, { ...; }>}
 */
export function governanceGuard(opts: { enabled?: () => boolean } = {},) {
  const enabled = opts.enabled ?? (() => true);
  return new Elysia({ name: "v1-governance-guard", },)
    .derive(() => ({ __governanceStart: Date.now(), }))
    .onBeforeHandle(governanceBeforeHook(enabled,),)
    .onAfterHandle(governanceAfterHook(enabled,),)
    // Promote derive + hooks onto the mounting instance - Elysia keeps plugin
    // hooks local to the plugin's own routes unless scoped explicitly.
    .as("scoped",);
}

/**
 * @param {unknown} prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { "rate-limit": { status: { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function governanceEndpoints(prefix = "/api/v1",) {
  return (
    new Elysia({ name: "v1-governance", },)
      .get(
        `${prefix}/rate-limit/status`,
        (ctx,) => {
          const userId = requireUserId(requestAuth(ctx,),);
          if (typeof userId !== "string") { return userId; }
          const url = new URL(ctx.request.url,);
          // ?path= can be attacker-shaped ('?path=://'); a malformed value
          // must degrade to the request path, never 500 the endpoint.
          let target: URL;
          try {
            target = new URL(url.searchParams.get("path",) ?? url.pathname, url.origin,);
          } catch {
            target = url;
          }

          const policy = policyForRoute(target.pathname,);
          const verdict = governanceRateLimiter.peek(`${userId}:${policy.name}`, policy,);
          return Response.json({
            policy: verdict.policy,
            limit: verdict.limit,
            remaining: verdict.remaining,
            windowSec: Math.round(policy.windowMs / 1000,),
          },);
        },
        {
          response: {
            200: t.Any(),
            401: ErrorResponse,
            429: ErrorResponse,
          },
        },
      )
      .get(
        `${prefix}/metrics`,
        (ctx,) => {
          const auth = requireAuth(ctx,);
          if (auth instanceof Response) { return auth; }
          const { userRole, } = auth;
          if (!can(userRole, "admin.system",)) {
            return jsonError("Admin access required", HttpStatus.Forbidden, ErrorCode.Forbidden,);
          }

          void exportOtlp(metrics,).catch(() => undefined);

          return new Response(renderPrometheus(metrics,), {
            headers: { "content-type": "text/plain; version=0.0.4; charset=utf-8", },
          },);
        },
        {
          response: {
            200: t.Any(),
            401: ErrorResponse,
            403: ErrorResponse,
            429: ErrorResponse,
          },
        },
      )
      .use(governanceStubRoutes(prefix,),)
  );
}
