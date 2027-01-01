// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { authCookieName, } from "../../config/instance-cookie";
import type { Config, } from "../../config/schema";
import {
  readCookieSecureOverrideFromEnv,
  resolveCookieSecure,
} from "../../middleware/csrf";
import {
  createRateLimiter,
  type RateLimiter,
} from "../../middleware/rate-limit";
import { parseCredentials, rateLimitResponse, } from "./request";
import {
  errorHtml,
  errorJson,
  errorResponse,
  escapeHtml,
  getTokenFromCookie,
  wantsJson,
} from "./responses";

// ── Rate limiting (per-IP, in-memory) ─────────────────────────

const LOGIN_MAX_ATTEMPTS = 10;
const REGISTER_MAX_ATTEMPTS = 3;
const DEMO_LOGIN_MAX_ATTEMPTS = 5;
const VERIFY_MAX_ATTEMPTS = 10;
const ENROLL_MAX_ATTEMPTS = 5;
const ACCOUNT_MAIL_MAX_ATTEMPTS = 5;
const ACCOUNT_TOKEN_MAX_ATTEMPTS = 10;
const PASSWORD_CHANGE_MAX_ATTEMPTS = 5;
const EMAIL_CHANGE_MAX_ATTEMPTS = 5;

// Module singletons are the production default; tests inject their own
// instance per file so parallel files never share mutable limiter state
// (BUG-rate-limiter-module-singletons-shared-across-test-files). Callers
// that need isolation pass a fresh `create*Limiter()` — each instance owns
// its own Map + prune timer.
//
// MULTI-INSTANCE DEPLOYMENT (TASK-register-username-race-and-rate-limiter-multi-instance-gap):
// these limiters are per-process in-memory Maps. In a multi-worker Bun
// cluster or any deployment serving /api/auth/* from more than one
// process, each process tracks its own bucket, so an attacker can multiply
// their effective budget by the worker count. The current production
// runtime is single-process (see src/server/start.ts), so the
// cross-instance gap does NOT fire today — keep this comment accurate:
// when multi-instance support is added, swap the store for a shared
// backend (Redis or SQLite) and route every request through it.
// ponytail: do not introduce a Redis dependency preemptively; the
// single-process deploy is the documented invariant.
const loginLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: LOGIN_MAX_ATTEMPTS, },);
const registerLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, maxRequests: REGISTER_MAX_ATTEMPTS, },);
const demoLoginLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: DEMO_LOGIN_MAX_ATTEMPTS, },);
const verifyLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: VERIFY_MAX_ATTEMPTS, },);
const enrollLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: ENROLL_MAX_ATTEMPTS, },);
const accountMailLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: ACCOUNT_MAIL_MAX_ATTEMPTS, },);
const accountTokenLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: ACCOUNT_TOKEN_MAX_ATTEMPTS, },);
const passwordChangeLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: PASSWORD_CHANGE_MAX_ATTEMPTS, },);
const emailChangeLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: EMAIL_CHANGE_MAX_ATTEMPTS, },);

/**
 * Build an isolated login limiter (same policy as the production default).
 * Tests call this per-file so resets never cross file boundaries.
 * @returns {{ check: (key: string) => boolean; clear: () => void; consume: (key: string, now?: number) => RateLimitResult; destroy: () => void; peek: (key: string, now?: number) => RateLimitResult; record: (key: string, now?: number) => void; refund: (key: string) => void; reset: (key: string) => void; }}
 */
export function createLoginLimiter(): RateLimiter {
  return createRateLimiter({ windowMs: 60_000, maxRequests: LOGIN_MAX_ATTEMPTS, },);
}

/**
 * Build an isolated register limiter (same policy as the production default).
 * @returns {{ check: (key: string) => boolean; clear: () => void; consume: (key: string, now?: number) => RateLimitResult; destroy: () => void; peek: (key: string, now?: number) => RateLimitResult; record: (key: string, now?: number) => void; refund: (key: string) => void; reset: (key: string) => void; }}
 */
export function createRegisterLimiter(): RateLimiter {
  return createRateLimiter({ windowMs: 60 * 60 * 1000, maxRequests: REGISTER_MAX_ATTEMPTS, },);
}

/**
 * Build an isolated demo-login limiter (same policy as the production default).
 * @returns {{ check: (key: string) => boolean; clear: () => void; consume: (key: string, now?: number) => RateLimitResult; destroy: () => void; peek: (key: string, now?: number) => RateLimitResult; record: (key: string, now?: number) => void; refund: (key: string) => void; reset: (key: string) => void; }}
 */
export function createDemoLoginLimiter(): RateLimiter {
  return createRateLimiter({ windowMs: 60_000, maxRequests: DEMO_LOGIN_MAX_ATTEMPTS, },);
}

/**
 * Build an isolated factor-verify limiter (same policy as the production default).
 * @returns {{ check: (key: string) => boolean; clear: () => void; consume: (key: string, now?: number) => RateLimitResult; destroy: () => void; peek: (key: string, now?: number) => RateLimitResult; record: (key: string, now?: number) => void; refund: (key: string) => void; reset: (key: string) => void; }}
 */
export function createVerifyLimiter(): RateLimiter {
  return createRateLimiter({ windowMs: 60_000, maxRequests: VERIFY_MAX_ATTEMPTS, },);
}

/**
 * Build an isolated factor-enrollment limiter (same policy as production).
 * @returns {{ check: (key: string) => boolean; clear: () => void; consume: (key: string, now?: number) => RateLimitResult; destroy: () => void; peek: (key: string, now?: number) => RateLimitResult; record: (key: string, now?: number) => void; refund: (key: string) => void; reset: (key: string) => void; }}
 */
export function createEnrollLimiter(): RateLimiter {
  return createRateLimiter({ windowMs: 60_000, maxRequests: ENROLL_MAX_ATTEMPTS, },);
}

/** Build an isolated account-code request limiter (per IP). */
export function createAccountMailLimiter(): RateLimiter {
  return createRateLimiter({ windowMs: 60_000, maxRequests: ACCOUNT_MAIL_MAX_ATTEMPTS, },);
}

/** Build an isolated account-code consumption limiter (per IP). */
export function createAccountTokenLimiter(): RateLimiter {
  return createRateLimiter({ windowMs: 60_000, maxRequests: ACCOUNT_TOKEN_MAX_ATTEMPTS, },);
}

/** Build an isolated password-change limiter (per user). */
export function createPasswordChangeLimiter(): RateLimiter {
  return createRateLimiter({ windowMs: 60_000, maxRequests: PASSWORD_CHANGE_MAX_ATTEMPTS, },);
}

/** Build an isolated email-change limiter (per user). */
export function createEmailChangeLimiter(): RateLimiter {
  return createRateLimiter({ windowMs: 60_000, maxRequests: EMAIL_CHANGE_MAX_ATTEMPTS, },);
}

// ── Cookie helpers ────────────────────────────────────────────

const TOKEN_COOKIE = "ll_token";
const COOKIE_PATH = "/";

/**
 * @param token
 * @param maxAgeSecs
 * @returns the `Set-Cookie` header value for the auth token
 */
function setTokenCookie(token: string, maxAgeSecs: number,): string {
  // Same decision as `csrf_token` (src/middleware/csrf.ts): explicit
  // LL_COOKIE_SECURE > effective TLS config > NODE_ENV=production. A Secure
  // cookie is dropped over plain HTTP, so TLS-off dev omits it.
  const secure = resolveCookieSecure(
    readCookieSecureOverrideFromEnv(process.env["LL_COOKIE_SECURE"],),
    process.env["NODE_ENV"] === "production",
  );

  const parts = [
    `${authCookieName()}=${token}`,
    `Path=${COOKIE_PATH}`,
    `Max-Age=${maxAgeSecs}`,
    "HttpOnly",
    "SameSite=Lax",
  ];

  if (secure) { parts.push("Secure",); }
  return parts.join("; ",);
}

// ── Client IP ─────────────────────────────────────────────────

/**
 * Rightmost XFF entry = the one the nearest trusted proxy appended.
 * @param request
 * @returns the proxy-appended client IP, or null when the header is absent or empty
 */
function forwardedForLast(request: Request,): string | null {
  const entries = request.headers.get("X-Forwarded-For",)?.split(",",);
  if (!entries || entries.length === 0) { return null; }
  const last = entries.at(-1,)?.trim();
  return last ? last : null;
}

/**
 * Resolve the rate-limiter bucket key for a request.
 * `peerIp` is the connection-derived address (Bun server.requestIP(request)),
 * threaded in from the Elysia route context — `request.remoteAddress` is never
 * set for plain HTTP, so it cannot be sourced from the Request alone.
 * Policy:
 * - peerIp known, trustProxy off → use the peer address (spoofed XFF ignored).
 * - peerIp known, trustProxy on → the nearest trusted proxy appended the
 * client IP to X-Forwarded-For; trust only its LAST (proxy-appended) entry, falling back to
 * x-real-ip / CF-Connecting-IP / the peer address.
 * - no peerIp (unit tests, exotic runtimes) → default deny: "unknown". All
 * such callers share one bucket by design rather than trusting headers.
 * @param request
 * @param config
 * @param peerIp
 * @returns the rate-limiter bucket key for this request
 */
function getClientIp(request: Request, config: Config, peerIp?: string | null,): string {
  if (!peerIp) { return "unknown"; }
  if (!config.server?.trustProxy) { return peerIp; }
  return (
    forwardedForLast(request,) ??
      request.headers.get("x-real-ip",) ??
      request.headers.get("CF-Connecting-IP",) ??
      peerIp
  );
}

// ── Test utilities ───────────────────────────────────────────

/**
 * @returns {void}
 */
export function resetLoginRateLimiter(): void {
  loginLimiter.clear();
}

/**
 * @returns {void}
 */
export function resetRegisterRateLimiter(): void {
  registerLimiter.clear();
}

/**
 * @returns {void}
 */
export function resetDemoLoginRateLimiter(): void {
  demoLoginLimiter.clear();
}

/**
 * @returns {void}
 */
export function resetVerifyRateLimiter(): void {
  verifyLimiter.clear();
}

/** Clear the production enrollment limiter (test isolation). */
export function resetEnrollRateLimiter(): void {
  enrollLimiter.clear();
}

export {
  accountMailLimiter,
  accountTokenLimiter,
  COOKIE_PATH,
  demoLoginLimiter,
  emailChangeLimiter,
  enrollLimiter,
  errorHtml,
  errorJson,
  errorResponse,
  escapeHtml,
  getClientIp,
  getTokenFromCookie,
  loginLimiter,
  parseCredentials,
  passwordChangeLimiter,
  rateLimitResponse,
  registerLimiter,
  setTokenCookie,
  TOKEN_COOKIE,
  verifyLimiter,
  wantsJson,
};
