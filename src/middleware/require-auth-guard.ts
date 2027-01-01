// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 265

// Central post-derive guard: closes the delegated-enforcement residual
// (derive-audit R1/R2 — fail-open owner_id===userId on nullable-owner rows).
// Unlisted routes fail closed (401); entries below trace to the audit allowlist.
import type { TranslatorFn, } from "../i18n/types";
import { registry, } from "../plugins";
import { normalizePluginRoutePath, } from "../plugins/registry-policy";
import { unauthorizedResponse, } from "../routes/http-utils";
import type { PrincipalKind, } from "./types";

export interface GuardIdentity {
  userId: string | null;
  userRole: string | null;
  t?: TranslatorFn | undefined;
}

interface AllowEntry {
  method: string;
  prefix: string;
  /** Match the pathname EXACTLY — no subpath under the prefix is allowed. */
  exact?: boolean;
}

const PUBLIC_ENTRIES: readonly AllowEntry[] = [
  { method: "POST", prefix: "/api/auth/login", },
  { method: "POST", prefix: "/api/v1/auth/login", },
  { method: "POST", prefix: "/api/auth/register", },
  { method: "POST", prefix: "/api/v1/auth/register", },
  { method: "POST", prefix: "/api/auth/claim-solo", exact: true, },
  { method: "POST", prefix: "/api/v1/auth/claim-solo", exact: true, },
  { method: "POST", prefix: "/api/demo-login", },
  { method: "POST", prefix: "/api/v1/demo-login", },
  { method: "POST", prefix: "/api/auth/logout", },
  { method: "POST", prefix: "/api/v1/auth/logout", },
  // Public account-code flows: logged-out callers only (account-code-routes).
  // EXACT match: a prefix match would leave every subpath under these
  // routes unauthenticated at the central guard.
  { method: "POST", prefix: "/api/auth/email/verify/request", exact: true, },
  { method: "POST", prefix: "/api/v1/auth/email/verify/request", exact: true, },
  { method: "POST", prefix: "/api/auth/email/verify", exact: true, },
  { method: "POST", prefix: "/api/v1/auth/email/verify", exact: true, },
  { method: "POST", prefix: "/api/auth/password/forgot", exact: true, },
  { method: "POST", prefix: "/api/v1/auth/password/forgot", exact: true, },
  { method: "POST", prefix: "/api/auth/password/reset", exact: true, },
  { method: "POST", prefix: "/api/v1/auth/password/reset", exact: true, },
  { method: "GET", prefix: "/health/live", },
  { method: "GET", prefix: "/health/ready", },
  { method: "GET", prefix: "/api/health", },
  { method: "GET", prefix: "/api/v1/health", },
  { method: "GET", prefix: "/metrics", },
  { method: "POST", prefix: "/api/telemetry/event", },
  // Anonymous sink: rate-limited, no domain rows (audit R3).
  { method: "POST", prefix: "/api/v1/telemetry/event", },
  // Anonymous log sink: no domain writes (audit R3).
  { method: "POST", prefix: "/api/frontend/logs", },
  { method: "POST", prefix: "/api/v1/frontend/logs", },
  // Stateless pure-compute calculators: no DB, no identity.
  { method: "POST", prefix: "/api/battle/morale", },
  { method: "POST", prefix: "/api/v1/battle/morale", },
  { method: "POST", prefix: "/api/battle/npc", },
  { method: "POST", prefix: "/api/v1/battle/npc", },
  { method: "POST", prefix: "/api/battle/resolution", },
  { method: "POST", prefix: "/api/v1/battle/resolution", },
  { method: "POST", prefix: "/api/battle/social", },
  { method: "POST", prefix: "/api/v1/battle/social", },
  { method: "POST", prefix: "/api/battle/weather", },
  { method: "POST", prefix: "/api/v1/battle/weather", },
  // HMAC trust (not session): verified per-request inside the handler.
  { method: "POST", prefix: "/api/v1/integrations/webhooks/", },
  // RSI agent tokens (agent-api-router ticket): authority IS the presented
  // bearer token, verified per-request by requireAgentScope inside the agent
  // surface (401 unknown/revoked, 403 wrong scope) — never the session chain.
  { method: "GET", prefix: "/api/agent/", },
  { method: "GET", prefix: "/api/v1/agent/", },
  { method: "POST", prefix: "/api/agent/", },
  { method: "POST", prefix: "/api/v1/agent/", },
  { method: "PUT", prefix: "/api/agent/", },
  { method: "PUT", prefix: "/api/v1/agent/", },
  { method: "PATCH", prefix: "/api/agent/", },
  { method: "PATCH", prefix: "/api/v1/agent/", },
  { method: "DELETE", prefix: "/api/agent/", },
  { method: "DELETE", prefix: "/api/v1/agent/", },
  // Peer-credential trust: PSK proof / peer credential checked in-handler.
  { method: "POST", prefix: "/api/mesh-reserve", },
  { method: "POST", prefix: "/api/mesh-deliver", },
  { method: "POST", prefix: "/api/peer-work/run", },
  // Guest-read carve-out: GET-only, role='guest', shapes below.
  { method: "GET", prefix: "/api/auth/me", },
  { method: "GET", prefix: "/api/v1/auth/me", },
  { method: "GET", prefix: "/api/emoji", },
  { method: "GET", prefix: "/api/v1/emoji", },
  { method: "GET", prefix: "/api/i18n/locales", },
  { method: "GET", prefix: "/api/v1/i18n/locales", },
  // RSI agent surface: bearer-token trust, verified in the route's own
  // requireAgentScope guard. The session guard must not reject these first.
  { method: "GET", prefix: "/api/v1/agent/whoami", },
  { method: "POST", prefix: "/api/v1/agent/worktrees", },
  { method: "POST", prefix: "/api/v1/agent/check", },
  { method: "GET", prefix: "/api/local-inference/manifest", },
  { method: "GET", prefix: "/api/v1/local-inference/manifest", },
  { method: "GET", prefix: "/api/local-inference/capability", },
  { method: "GET", prefix: "/api/v1/local-inference/capability", },
  { method: "GET", prefix: "/api/age-gate/status", },
  { method: "GET", prefix: "/api/v1/age-gate/status", },
  { method: "GET", prefix: "/.well-known/host-meta", },
  { method: "GET", prefix: "/.well-known/webfinger", },
  { method: "GET", prefix: "/.well-known/nodeinfo", },
  { method: "GET", prefix: "/nodeinfo/2.1", },
  { method: "GET", prefix: "/api/instance-state", },
  { method: "GET", prefix: "/.well-known/loop-lore/build-id", },
  // Admin build-id: EXACT match. The route gates on admin.system itself; a
  // prefix entry would leave every /api/admin/build-id/<subpath> at the guard.
  { method: "GET", prefix: "/api/admin/build-id", exact: true, },
];

export const GUEST_READ_SHAPES: readonly (readonly string[])[] = [
  ["worlds",],
  ["worlds", ":id",],
  ["worlds", ":id", "locations",],
  ["worlds", ":id", "locations", ":id",],
  ["chats",],
  ["chats", ":id",],
  ["chats", ":id", "messages",],
  ["messages", ":id",],
  ["messages", ":id", "variants",],
  ["messages", ":id", "variant",],
  ["templates",],
  ["templates", ":id",],
  ["actors",],
  ["actors", ":id",],
];

/** Whether a stripped path matches one of the guest GET read shapes. */
export function isGuestReadPath(stripped: string,): boolean {
  const segs = stripped.split("/",).filter((s,) => s.length > 0);
  return GUEST_READ_SHAPES.some((shape,) =>
    shape.length === segs.length && shape.every((part, i,) => part === ":id" || part === segs[i])
  );
}

/**
 * Whether a request (method + full pathname) is a guest-tier GET read.
 * Single-sources the `/api` / `/api/v1` strip + shape match used by both
 * {@link isAllowlisted} and the guest read rate limiter
 * (`src/middleware/guest-rate-limit.ts`), so the two can never drift.
 * @param method - request method (any case)
 * @param pathname - full request pathname (version prefix still on)
 * @returns true when the method is GET and the stripped path is a guest read shape
 */
export function isGuestReadRequest(method: string, pathname: string,): boolean {
  if (method.toUpperCase() !== "GET") { return false; }
  const stripped = stripApiVersion(pathname,);

  return stripped !== null && isGuestReadPath(stripped,);
}

/**
 * Strip the `/api` or `/api/v1` prefix from a request pathname — the form
 * `GUEST_READ_SHAPES` and plugin dispatch match against. Null when the path
 * is outside the versioned API surface.
 * @param pathname - full request pathname
 * @returns the version-stripped path, or null when not under `/api`
 */
export function stripApiVersion(pathname: string,): string | null {
  return pathname.startsWith("/api/v1/",)
    ? pathname.slice("/api/v1".length,)
    : pathname.startsWith("/api/",)
    ? pathname.slice("/api".length,)
    : null;
}

function isNonApiGet(method: string, pathname: string,): boolean {
  if (method !== "GET") { return false; }
  if (pathname === "/" || pathname === "/chat" || pathname === "/register") { return true; }
  if (pathname.startsWith("/views/",)) { return true; }
  if (pathname.startsWith("/api/views/",)) { return true; }
  if (!pathname.startsWith("/api",)) { return true; }
  return false;
}

/**
 * Whether a version-stripped path's segments are exactly one of the
 * scoped project shapes (reads plus D-5 enrol/heartbeat/instances),
 * segment-exact — sibling/prefix paths excluded. Shared by
 * `isIntegrationAgentPath` (the external-agent surface whitelist) and the
 * `llra_` agent-token bridge (`middleware/auth/agent-token.ts`), so the
 * two can never drift.
 * @param segments - the stripped path split on `/`, leading empty dropped
 * @returns true for the scoped project route shapes only
 */
function isProjectSegments(segments: readonly string[],): boolean {
  if (segments[0] !== "projects" || segments.some((s,) => s === "")) { return false; }
  if (segments.length === 1 || segments.length === 2) { return true; }
  if (segments.length > 4) { return false; }
  if (segments[2] === "worktrees") { return true; }
  // D-5 enrolment shapes: exactly three segments, no deeper nesting.
  return segments.length === 3 &&
    (segments[2] === "enrol" || segments[2] === "heartbeat" || segments[2] === "instances");
}

/**
 * Whether a full request pathname is one of the scoped project shapes
 * (see `isProjectSegments`): the ONLY surfaces the `llra_` bridge
 * may resolve a principal on.
 * @param pathname - full request pathname (version prefix still on)
 * @returns true when the version-stripped path is a scoped project shape
 */
export function isScopedProjectPath(pathname: string,): boolean {
  // Ignore ONE trailing slash, exactly like `isIntegrationAgentPath`.
  const normalized = pathname.length > 1 && pathname.endsWith("/",) ? pathname.slice(0, -1,) : pathname;
  const stripped = stripApiVersion(normalized,);
  if (stripped === null) { return false; }
  return isProjectSegments(stripped.split("/",).slice(1,),);
}

/**
 * Whether a request path is an integration-agent surface — the ONLY routes a
 * `principalKind: "external-agent"` principal (an integration token, ADR
 * credentials-issuer-model admin-scoped slice) may reach: the facade REST op
 * surface, its manifest, the MCP transport (all under `integrations/`), and
 * the facade capability manifest (`/capabilities` — the machine-readable
 * description of the ops: names and schemas only, never user data).
 * Deliberately EXCLUDES the webhook receivers under `integrations/webhooks/`
 * (their authority is the per-adapter HMAC proof checked in-handler, and a
 * token principal has no business there) and the admin token CRUD
 * (`/admin/integration-tokens` — tokens can never mint or revoke tokens;
 * that surface stays JWT-admin-only). Every other path fail-closes for
 * token principals.
 * @param pathname - full request pathname (version prefix still on)
 * @returns true when the version-stripped path is the capability manifest,
 *   or sits under `integrations` but outside `integrations/webhooks/`
 */
export function isIntegrationAgentPath(pathname: string,): boolean {
  // Ignore ONE trailing slash so `/capabilities/` authorizes like
  // `/capabilities`; no other normalization (root, doubled slashes, case).
  const normalized = pathname.length > 1 && pathname.endsWith("/",) ? pathname.slice(0, -1,) : pathname;
  const stripped = stripApiVersion(normalized,);
  if (stripped === null) { return false; }
  // `stripApiVersion` keeps the leading slash: "/integrations/...". Segment-
  // exact, so lookalikes like `/integrations-webhooks` never match.
  if (stripped === "/capabilities") { return true; }
  // D-3/D-5 scoped project shapes: segment-exact reads (list, detail,
  // worktrees, one worktree) plus enrol/heartbeat/instances — no prefixes.
  if (isProjectSegments(stripped.split("/",).slice(1,),)) { return true; }

  if (!(stripped.startsWith("/integrations/",) || stripped === "/integrations")) {
    return false;
  }

  // Webhook receivers stay off-limits in BOTH slash forms: the normalization
  // above turns `/integrations/webhooks/` into the bare directory, which the
  // prefix test alone would no longer exclude.
  return stripped !== "/integrations/webhooks" && !stripped.startsWith("/integrations/webhooks/",);
}

/**
 * Plugin-declared open routes: a plugin route with neither `requiresAuth`
 * nor `permissions` is public by contract (`route-access.ts`), and the
 * guard must honor that — otherwise a fail-closed check at the app layer
 * would 401 routes the registry deliberately leaves open. Requires-auth
 * and permission-gated plugin routes are NOT allowlisted: they fall
 * through to the guarded default (401 for null userId), matching the
 * dispatch-time denial without running the handler.
 *
 * Paths are normalized exactly like dispatch (`loader.ts`) and matched
 * on the version-stripped form, since the v1 hop strips `/api/v1` before
 * dispatch: an `/api/v1/...` request matches a plugin route registered
 * with or without the plugin's own `/api` prefix.
 */
/**
 * Segment-exact path match for a registered plugin route: every segment must
 * be equal, and a `:name` route segment matches any one path segment. Used
 * instead of a substring test so `/plugin` never matches `/plugin-extra` and
 * parameterized open routes (`/plugin/:id`) are honored.
 * @param path - normalized request path
 * @param routePath - normalized registered route path
 */
export function matchesPluginRoutePath(path: string, routePath: string,): boolean {
  const pathSegments = path.split("/",);
  const routeSegments = routePath.split("/",);
  if (pathSegments.length !== routeSegments.length) { return false; }

  return routeSegments.every(
    (segment, index,) => segment.startsWith(":",) || segment === pathSegments[index],
  );
}

function isOpenPluginRoute(method: string, pathname: string,): boolean {
  const normalized = normalizePluginRoutePath(pathname,);
  const stripped = pathname.startsWith("/api/v1/",)
    ? [
      normalized,
      normalizePluginRoutePath(pathname.slice("/api/v1".length,),),
      normalizePluginRoutePath(`/api${pathname.slice("/api/v1".length,)}`,),
    ]
    : [normalized,];

  for (const route of registry.getEnabledRoutes()) {
    if (route.method !== method) { continue; }

    const routePath = normalizePluginRoutePath(route.path,);
    if (!stripped.some((candidate,) => matchesPluginRoutePath(candidate, routePath,))) { continue; }

    if (route.requiresAuth === true) { return false; }

    if ((route.permissions?.length ?? 0) > 0) { return false; }

    return true;
  }

  return false;
}

/** Whether a pathname matches one allowlist entry (exact entries match the
 * prefix path only; prefix entries also match their subpaths). */
function matchesAllowEntry(entry: AllowEntry, pathname: string,): boolean {
  const base = entry.prefix.endsWith("/",) ? entry.prefix.slice(0, -1,) : entry.prefix;
  // Ignore ONE trailing slash so `/x/` and `/x` authorize identically; no
  // other normalization (no case folding, no prefix widening).
  const path = pathname.length > 1 && pathname.endsWith("/",) ? pathname.slice(0, -1,) : pathname;
  if (entry.exact) { return path === base; }

  return path === base || path.startsWith(base + "/",);
}

/**
 * The method a request is evaluated under: Elysia's Bun adapter dispatches
 * HEAD to the GET handler with full hooks, so HEAD must clear the GET bar
 * instead of skipping the guard entirely.
 * @param method - request method (any case)
 * @returns "GET" for HEAD, otherwise the uppercased method
 */
export function effectiveGuardMethod(method: string,): string {
  const upper = method.toUpperCase();
  return upper === "HEAD" ? "GET" : upper;
}

export function isAllowlisted(method: string, pathname: string, userRole: string | null,): boolean {
  const upper = effectiveGuardMethod(method,);

  for (const entry of PUBLIC_ENTRIES) {
    if (upper !== entry.method) { continue; }
    if (matchesAllowEntry(entry, pathname,)) { return true; }
  }

  // OPTIONS stays blanket-allowed: it is a CORS preflight, no route handler
  // answers it and it exposes no response data.
  if (upper === "OPTIONS") { return true; }

  if (isNonApiGet(upper, pathname,)) { return true; }

  if (isOpenPluginRoute(upper, pathname,)) { return true; }

  if (userRole === "guest" && isGuestReadRequest(upper, pathname,)) { return true; }

  return false;
}

export function requireAuthGuard(ctx: {
  request: Request;
  userId?: string | null;
  userRole?: string | null;
  /**
   * The auth derive ALWAYS resolves it. Optional in the type only because
   * Elysia cannot type app-level derive fields — an identity WITHOUT a kind
   * is rejected below (deny-by-default; no default-principal fallback).
   */
  principalKind?: PrincipalKind | null;
  set: { status?: number | string };
  t?: TranslatorFn | undefined;
},): Response | undefined {
  const { request, set, } = ctx;

  const userId = ctx.userId ?? null;
  if (userId) {
    // An identity with no resolved kind never passed the auth seam (a bare
    // mount that bypassed the derive). Fail closed — assume nothing.
    if (ctx.principalKind == null) {
      set.status = 401;
      return unauthorizedResponse(undefined, ctx.t,);
    }

    // Integration-token principals are surface-confined (fail-closed): a
    // valid token identity reaches ONLY the integration-agent surfaces above,
    // never the general API. Belt-and-braces with the seam's own off-surface
    // rejection in authenticate-request.ts — both sides import the SAME
    // predicate, so they cannot drift.
    if (
      ctx.principalKind === "external-agent" && !isIntegrationAgentPath(new URL(request.url,).pathname,)
    ) {
      set.status = 401;
      return unauthorizedResponse(undefined, ctx.t,);
    }

    return undefined;
  }

  const url = new URL(request.url,);
  if (isAllowlisted(request.method, url.pathname, ctx.userRole ?? null,)) { return undefined; }

  set.status = 401;

  return unauthorizedResponse(undefined, ctx.t,);
}
