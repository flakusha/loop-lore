// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Elysia plugin that wires `decideCsrf` (from `./csrf.ts`) into the request
 * lifecycle. Lives in a separate file from `csrf.ts` to keep the helpers
 * below the 250-line size limit enforced by `bun run check` (`size - strict`).
 *
 * `applyCsrfPlugin` is the SINGLE source of truth for the production CSRF
 * wiring: `src/elysia-app.ts` (production) and
 * `src/middleware/csrf.integration.test.ts` both import and apply it, so
 * there is no second copy of the onBeforeHandle / onAfterHandle logic
 * that could drift.
 *
 * The plugin reads `request`, `route`, `requestId`, and `sessionId` from
 * the Elysia context. Callers MUST register `requestIdMiddleware()` and an
 * auth `derive({ sessionId })` upstream so those fields exist when the
 * plugin runs.
 */

import { jsonStringifyOr, } from "../utils";
import {
  cookieForDecision,
  decideCsrf,
} from "./csrf";
import type { CsrfDecision, CsrfMiddlewareOptions, } from "./csrf";
export type { CsrfMiddlewareOptions, };

/**
 * Context field carrying the decision made in `beforeHandle` so
 * `afterHandle` reuses it instead of recomputing it for the same request.
 */
interface CsrfPluginCtx {
  csrfDecision?: CsrfDecision;
}
/**
 * Build the 403 JSON response used when CSRF verification rejects a
 * request. Kept as an export so production and test code share the exact
 * same body.
 * @returns {Response}
 */
export function csrfForbiddenResponse(): Response {
  const body = jsonStringifyOr({
    error: "csrf_verification_failed",
    message: "CSRF token missing or invalid.",
  },);

  return new Response(body, {
    status: 403,
    headers: { "content-type": "application/json", },
  },);
}

/**
 * Pair of callbacks returned by `csrfPlugin`. Each takes the Elysia
 * context (typed as `unknown` to keep this file decoupled from the
 * Elysia version's enormous generic surface).
 */
export interface CsrfPlugin {
  /** Run inside Elysia `onBeforeHandle`. Returns a Response to short-circuit (403) or undefined to continue. */
  readonly beforeHandle: (ctx: unknown,) => Response | undefined;
  /** Run inside Elysia `onAfterHandle`. Never short-circuits. */
  readonly afterHandle: (ctx: unknown,) => void;
}

/**
 * Build the per-app CSRF plugin instance. `opts` is captured at
 * registration time so the hot-path does not re-read config on every
 * request.
 * @param opts
 * @returns {CsrfPlugin}
 */
export function csrfPlugin(opts: CsrfMiddlewareOptions,): CsrfPlugin {
  return {
    /**
     * @param {unknown} ctx
     * @returns {Response | undefined}
     */
    beforeHandle(ctx: unknown,): Response | undefined {
      const c = ctx as CsrfPluginCtx & {
        request: Request;
        route: string | null;
        requestId?: string;
        sessionId?: string | null;
        userId?: string | null;
        set: { status?: number };
      };

      const decision = decideCsrf(opts, {
        method: c.request.method,
        routePattern: c.route ?? null,
        headers: c.request.headers,
        sessionId: c.sessionId ?? null,
        requestId: c.requestId ?? "anon",
        userId: c.userId ?? null,
      },);

      if (!decision.ok) {
        c.set.status = 403;
        return csrfForbiddenResponse();
      }

      c.csrfDecision = decision;
      return undefined;
    },
    /**
     * @param {unknown} ctx
     * @returns {void}
     */
    afterHandle(ctx: unknown,): void {
      const c = ctx as CsrfPluginCtx & {
        request: Request;
        route: string | null;
        requestId?: string;
        sessionId?: string | null;
        userId?: string | null;
        response?: unknown;
        set: { headers: Record<string, string | string[] | undefined> };
      };

      // A publicly cacheable response (static/docs assets) must not carry a
      // Set-Cookie: shared caches refuse to store it, silently defeating the
      // public caching headers, and a token pinned into a shared cache would
      // hand the binding of one client to another. Anonymous clients are
      // already skipped by the issuance path (no session, no solo userId).
      const response = c.response;
      if (response instanceof Response && response.headers.get("cache-control",)?.includes("public",)) {
        return;
      }

      // `beforeHandle` always ran first on the same context; the fallback
      // only serves callers that invoke this hook on its own.
      const decision = c.csrfDecision ?? decideCsrf(opts, {
        method: c.request.method,
        routePattern: c.route ?? null,
        headers: c.request.headers,
        sessionId: c.sessionId ?? null,
        requestId: c.requestId ?? "anon",
        userId: c.userId ?? null,
      },);

      const cookieHeader = cookieForDecision(decision, opts,);
      if (cookieHeader === null) { return; }
      // Elysia mutation point — `ctx.set.headers` is a plain object (not a
      // Headers instance) in Elysia 1.4, so direct assignment is the
      // supported API. Never clobber another Set-Cookie: an exempt session-
      // minting POST (login/register/demo-login) sets `ll_token` in the same
      // response, so merge into array form instead of overwriting it.
      const existing = c.set.headers["set-cookie"];
      c.set.headers["set-cookie"] = existing === undefined
        ? cookieHeader
        : Array.isArray(existing,)
        ? [...existing, cookieHeader,]
        : [existing, cookieHeader,];
    },
  };
}

/**
 * Register the CSRF plugin onto an Elysia instance.
 * Production wiring uses this; tests may either use it directly or call
 * the individual `beforeHandle` / `afterHandle` callbacks for finer
 * control. The accepted `app` shape is structural — a subset of Elysia —
 * so this module does not need to import the Elysia type.
 * @param app
 * @param app.onBeforeHandle
 * @param app.onAfterHandle
 * @param opts
 * @returns {void}
 */
export function applyCsrfPlugin(
  app: {
    onBeforeHandle: (cb: (ctx: unknown,) => unknown,) => unknown;
    onAfterHandle: (cb: (ctx: unknown,) => void,) => unknown;
  },
  opts: CsrfMiddlewareOptions,
): void {
  const plugin = csrfPlugin(opts,);
  app.onBeforeHandle(plugin.beforeHandle,);
  app.onAfterHandle(plugin.afterHandle,);
}
