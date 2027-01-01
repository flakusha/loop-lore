// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 320

/**
 * CSRF middleware backed by `Bun.CSRF` — double-submit cookie: mint on safe
 * methods into a non-HttpOnly `csrf_token` cookie, verify `X-CSRF-Token` on
 * unsafe methods, 403 on mismatch. https://bun.com/docs/runtime/csrf
 */

import { DEFAULT_INSTANCE_SLUG, resolveInstanceSlug, } from "../config/state-dir";
import { verifyMeshBearer, } from "../federation/mesh-proof";
import type { Logger, } from "../logger";

export const CSRF_HEADER = "x-csrf-token";
export const CSRF_COOKIE = "csrf_token";
export const CSRF_COOKIE_MAX_AGE_SECS = 86_400; // 24h, mirrors Bun.CSRF default expiry

/**
 * Session-minting routes (login/register/demo-login) are CSRF-exempt: the
 * sessionId binding does not exist until the handler runs. `/api/auth/logout`
 * is deliberately NOT exempt — see BUG-logout-route-exempt-from-csrf-verification-logoff-csrf.
 */
export const CSRF_EXEMPT_ROUTES: ReadonlySet<string> = new Set([
  // v0
  "POST /api/auth/login",
  "POST /api/auth/register",
  "POST /api/auth/claim-solo",
  "POST /api/demo-login",
  // v1
  "POST /api/v1/auth/login",
  "POST /api/v1/auth/register",
  "POST /api/v1/auth/claim-solo",
  "POST /api/v1/demo-login",
  // (same rationale as v0, above)
  "POST /api/v1/telemetry/event",
],);

/** HTTP methods that require CSRF verification when the route is not exempt. */
const UNSAFE_METHODS: ReadonlySet<string> = new Set([
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
],);

/** */
export interface CsrfMiddlewareOptions {
  /** HMAC secret passed to `Bun.CSRF.generate`/`verify`. Required. */
  secret: string;
  /** Whether CSRF protection is enabled. When false, middleware is a no-op. */
  enabled: boolean;
  /** Override the `Secure` flag decision (mirrors `LL_COOKIE_SECURE`). */
  cookieSecureOverride?: boolean | undefined;
  /**
   * Whether to emit `Secure` when `NODE_ENV === "production"` and no override
   * is provided. Defaults to true.
   */
  cookieSecureInProd?: boolean | undefined;
  /** Logger used for security-event audit lines. Optional. */
  logger?: Logger | undefined;
  /** Mesh PSK: when set, mesh POSTs must carry its PSK-derived bearer proof. */
  meshPsk?: string | undefined;
}

/**
 * Whether the request authenticates via an Authorization bearer header
 * (JWT session token or integration token) — see the verification-path
 * skip in {@link decideCsrf} for why these are outside CSRF scope.
 * @param headers - request headers
 * @returns true when an `Authorization: Bearer ...` header is present
 */
function hasBearerAuthorization(headers: Headers,): boolean {
  return headers.get("authorization",)?.startsWith("Bearer ",) === true;
}

let cookieTlsConfigured = false;

/**
 * Wire the effective server TLS config into the shared cookie `Secure`
 * decision. Called once per app creation from `src/elysia-app.ts`; the
 * module default is false so plain-HTTP deployments and unit tests keep
 * usable cookies.
 * ponytail: one process-wide value — one TLS config per process today.
 * @param tlsConfigured truthy when `config.server.tls` is configured
 */
export function configureCookieTls(tlsConfigured: boolean,): void {
  cookieTlsConfigured = tlsConfigured === true;
}

/**
 * Resolve the `Secure` flag for BOTH `ll_token` and `csrf_token`.
 * First match wins: explicit override > effective TLS config > prod default.
 * @param override explicit `LL_COOKIE_SECURE` override
 * @param prodDefault `NODE_ENV === "production"` default
 * @returns {boolean}
 */
export function resolveCookieSecure(
  override: boolean | undefined,
  prodDefault: boolean,
): boolean {
  if (override !== undefined) { return override; }
  return cookieTlsConfigured || prodDefault;
}

/**
 * Read the `LL_COOKIE_SECURE` env var into the `cookieSecureOverride` shape
 * expected by `resolveCookieSecure`. Returns:
 *   - `true` when `LL_COOKIE_SECURE=true`  (force Secure, override NODE_ENV)
 *   - `false` when `LL_COOKIE_SECURE=false` (force non-Secure, override NODE_ENV)
 *   - `undefined` when unset (defer to effective TLS config, then NODE_ENV)
 *
 * Mirrors `src/routes/auth/shared.ts::setTokenCookie` so both cookies stay in
 * sync. Centralized so tests can assert the mapping without spinning up the
 * full Elysia app.
 * @param {string | undefined} envValue
 * @returns {boolean | undefined}
 */
export function readCookieSecureOverrideFromEnv(
  envValue: string | undefined,
): boolean | undefined {
  if (envValue === "true") { return true; }
  if (envValue === "false") { return false; }
  return undefined;
}

/**
 * Build the Set-Cookie header value for a freshly minted CSRF token.
 *
 * NOT HttpOnly — the frontend reads the cookie via `document.cookie` and
 * echoes the value in the `X-CSRF-Token` header. `SameSite=Lax` is the
 * defense-in-depth counterpart that prevents cross-site POSTs from sending
 * the cookie in the first place.
 * @param token
 * @param opts
 * @param opts.secure
 * @param opts.maxAgeSecs
 * @returns {string}
 */
export function buildCsrfCookie(
  token: string,
  opts: { secure: boolean; maxAgeSecs: number },
): string {
  const parts: string[] = [
    `${CSRF_COOKIE}=${token}`,
    "Path=/",
    `Max-Age=${opts.maxAgeSecs}`,
    "SameSite=Lax",
  ];

  if (opts.secure) { parts.push("Secure",); }
  return parts.join("; ",);
}

/**
 * Bind a CSRF token to this instance as well as the session. Cookies ignore
 * ports, so a token minted by a sibling instance must not verify here when
 * both servers share one browser cookie jar. The default instance keeps the
 * historical binding.
 * @param sessionId Session id or anonymous/solo binding
 * @returns Instance-scoped binding
 */
function instanceScopedBinding(sessionId: string,): string {
  const slug = resolveInstanceSlug();
  return slug === DEFAULT_INSTANCE_SLUG ? sessionId : `${slug}::${sessionId}`;
}

/**
 * Mint a CSRF token bound to the requesting session.
 *
 * `sessionId` MUST be stable for the lifetime of the token. For pre-auth
 * requests, callers pass `anonymous::<requestId>` so the token is bound to
 * that specific request and cannot be replayed by a different unauthenticated
 * visitor.
 * @param secret
 * @param sessionId
 * @param opts
 * @param opts.expiresInMs
 * @returns {string}
 */
export function mintCsrfToken(
  secret: string,
  sessionId: string,
  opts: { expiresInMs?: number },
): string {
  return Bun.CSRF.generate(secret, {
    sessionId: instanceScopedBinding(sessionId,),
    expiresIn: opts.expiresInMs ?? CSRF_COOKIE_MAX_AGE_SECS * 1000,
  },);
}

/**
 * Verify a client-supplied CSRF token against the expected session binding.
 *
 * Returns true when the token is well-formed, not expired, and bound to the
 * same sessionId that issued it. Returns false otherwise — callers MUST treat
 * false as 403.
 * @param secret
 * @param token
 * @param sessionId
 * @returns {boolean}
 */
export function verifyCsrfToken(
  secret: string,
  token: string,
  sessionId: string,
): boolean {
  if (token.length === 0) { return false; }
  return Bun.CSRF.verify(token, {
    secret,
    sessionId: instanceScopedBinding(sessionId,),
    maxAge: CSRF_COOKIE_MAX_AGE_SECS * 1000,
  },);
}

/**
 * Read the `csrf_token` cookie value from a `Cookie` header string. Returns
 * `null` when the cookie is absent.
 *
 * Intentionally lenient: rejects only malformed pairs. We do NOT decode —
 * the cookie value is opaque to the server (Bun.CSRF tokens are base64url
 * by default and carry their own structure).
 * @param cookieHeader
 * @returns {string | null}
 */
export function readCsrfCookie(cookieHeader: string | null,): string | null {
  if (cookieHeader === null) { return null; }
  // The regex mirrors src/regex/cookies.ts CSRF_TOKEN but inlined so this
  // module has zero runtime dependencies on the regex registry.
  const match = /(?:^|;\s*)csrf_token=([^;]+)/.exec(cookieHeader,);
  return match?.[1] ?? null;
}

/** */
export interface CsrfDecision {
  /** Whether verification passed (true) or failed (false) for unsafe routes. */
  ok: boolean;
  /** Token to issue via Set-Cookie on the outgoing response, when applicable. */
  cookieToIssue: string | null;
}

/**
 * Decide CSRF outcome for a single request.
 *
 * Pure function — no side effects, no I/O. Callers wire it into `onBeforeHandle`
 * (for the 403 branch) and `onAfterHandle` (for the Set-Cookie branch).
 * @param opts - Resolved middleware options.
 * @param args - Per-request state: method, route pattern, headers, and the
 *   sessionId resolved by the auth middleware (`null` for unauthenticated).
 * @param args.method
 * @param args.routePattern
 * @param args.headers
 * @param args.sessionId
 * @param args.requestId
 * @param args.userId
 * @returns {CsrfDecision}
 */
export function decideCsrf(
  opts: CsrfMiddlewareOptions,
  args: {
    method: string;
    routePattern: string | null;
    headers: Headers;
    sessionId: string | null;
    requestId: string;
    /** Acting user id resolved by the auth middleware (solo fallback sets this even without a session). */
    userId?: string | null;
  },
): CsrfDecision {
  if (!opts.enabled) {
    return { ok: true, cookieToIssue: null, };
  }

  const method = args.method.toUpperCase();
  const routeKey = `${method} ${args.routePattern ?? "?"}`;
  const isUnsafe = UNSAFE_METHODS.has(method,);
  const isExempt = CSRF_EXEMPT_ROUTES.has(routeKey,);

  // ── Verification path (unsafe methods, non-exempt routes) ────────
  if (isUnsafe && !isExempt) {
    // Peer mesh POSTs are exempt ONLY when they carry the PSK-derived
    // bearer proof. There is no blanket route exemption: an
    // unauthenticated caller still hits the double-submit check (and fails).
    if (
      opts.meshPsk &&
      (routeKey.startsWith("POST /api/mesh-",) || routeKey.startsWith("POST /api/mesh/",))
    ) {
      if (!verifyMeshBearer(opts.meshPsk, args.headers.get("authorization",),)) {
        opts.logger?.warn("csrf.mesh_peer_proof_failed", { method, route: routeKey, },);
        return { ok: false, cookieToIssue: null, };
      }

      return { ok: true, cookieToIssue: null, };
    }

    // Bearer-credential requests (JWT session token or integration token)
    // carry their proof in the Authorization header — a NON-ambient
    // credential a cross-site page cannot attach: setting a custom header
    // triggers a CORS preflight, so no third-party origin can forge the
    // request. The double-submit cookie defends cookie-borne sessions
    // (where the credential is attached implicitly by the browser); it is
    // meaningless for header-authenticated API clients, which by design
    // hold no cookies. Cookie flows below are unchanged.
    if (hasBearerAuthorization(args.headers,)) {
      return { ok: true, cookieToIssue: null, };
    }

    const headerToken = args.headers.get(CSRF_HEADER,);
    const cookieToken = readCsrfCookie(args.headers.get("cookie",),);
    // Double-submit cookie requires BOTH the header AND the cookie to be
    // present and equal. Accepting either alone (the previous
    // `headerToken ?? cookieToken` fallback) defeats the pattern: an
    // attacker who can read the cookie via a sibling subdomain, or set
    // the cookie via a same-site XSS, can mint a forged request carrying
    // only one half. Requiring both halves makes the cookie AND the
    // header each independently non-leakable. See
    // BUG-csrf-verification-accepts-cookie-only-token-defeating-do.
    if (headerToken === null || cookieToken === null) {
      opts.logger?.warn("csrf.missing_token", {
        method,
        route: routeKey,
        sessionId: args.sessionId,
        hasHeader: headerToken !== null,
        hasCookie: cookieToken !== null,
      },);

      return { ok: false, cookieToIssue: null, };
    }

    if (headerToken !== cookieToken) {
      opts.logger?.warn("csrf.header_cookie_mismatch", { method, route: routeKey, },);
      return { ok: false, cookieToIssue: null, };
    }

    // Bind to the authenticated session when present. Solo mode has no
    // session row (authenticate.ts sets sessionId=null) but DOES resolve a
    // stable acting userId — bind to that, because a per-request
    // `anonymous::<requestId>` binding can never verify: the token is
    // minted on one request and presented on another, and the request id
    // differs. BUG-csrf-solo-mode-binding-per-request-id-403.
    // Truly anonymous requests (no session, no userId) keep the per-request
    // binding. The issuance path mints no token for them, so a token can only
    // verify on the request it was minted for.
    const verifyBinding = args.sessionId ?? (args.userId ? `solo::${args.userId}` : `anonymous::${args.requestId}`);
    const ok = verifyCsrfToken(opts.secret, headerToken, verifyBinding,);
    if (!ok) {
      opts.logger?.warn("csrf.verify_failed", { method, route: routeKey, sessionId: args.sessionId, },);
      return { ok: false, cookieToIssue: null, };
    }

    return { ok: true, cookieToIssue: null, };
  }

  // ── Issuance path (safe methods OR exempt routes) ─────────────────
  // Issuance binding MUST mirror the verification binding above: the token
  // minted here is verified on a LATER request, so both paths must resolve
  // the same STABLE key (session id → solo userId). A request with neither
  // has no stable binding: its per-request `anonymous::<requestId>` token
  // can never verify (the next request carries another request id), so no
  // token is minted for it. That also keeps the double-submit cookie off
  // anonymous clients — the cookie defends cookie-borne sessions, and an
  // anonymous client holds none.
  const issueBinding = args.sessionId ?? (args.userId ? `solo::${args.userId}` : null);
  if (issueBinding === null) {
    return { ok: true, cookieToIssue: null, };
  }

  // Skip issuance when the client already carries a valid token bound to
  // the current session — avoids re-writing the cookie on every GET and
  // lets the browser reuse the existing one until it expires.
  const existingCookie = readCsrfCookie(args.headers.get("cookie",),);
  if (existingCookie !== null && verifyCsrfToken(opts.secret, existingCookie, issueBinding,)) {
    return { ok: true, cookieToIssue: null, };
  }

  const token = mintCsrfToken(opts.secret, issueBinding, {},);
  return { ok: true, cookieToIssue: token, };
}

/**
 * Build the Set-Cookie header value for a freshly-decided token, honoring the
 * `Secure` decision matrix.
 * @param decision
 * @param opts
 * @returns {string | null}
 */
export function cookieForDecision(
  decision: CsrfDecision,
  opts: CsrfMiddlewareOptions,
): string | null {
  if (decision.cookieToIssue === null) { return null; }
  const secure = resolveCookieSecure(
    opts.cookieSecureOverride,
    // Production default applies only when neither an explicit override nor
    // the effective TLS config resolved it in the shared helper. Plain-HTTP
    // dev keeps working cookies. See
    // BUG-csrf-cookie-secure-flag-hardcoded-true-breaks-over-plain.
    opts.cookieSecureInProd ?? process.env["NODE_ENV"] === "production",
  );

  return buildCsrfCookie(decision.cookieToIssue, {
    secure,
    maxAgeSecs: CSRF_COOKIE_MAX_AGE_SECS,
  },);
}
