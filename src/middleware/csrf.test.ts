// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import {
  buildCsrfCookie,
  configureCookieTls,
  cookieForDecision,
  CSRF_COOKIE,
  CSRF_HEADER,
  decideCsrf,
  mintCsrfToken,
  readCookieSecureOverrideFromEnv,
  readCsrfCookie,
  resolveCookieSecure,
  verifyCsrfToken,
} from "./csrf";

const SECRET = "test-secret-do-not-use-in-prod-min-32-chars-required-here";
const ALT_SECRET = "different-secret-also-needs-min-32-chars-for-hmac-stability";

/**
 * @param parts
 */
function makeHeaders(parts: Record<string, string>,): Headers {
  const h = new Headers();
  for (const [k, v,] of Object.entries(parts,)) { h.set(k, v,); }
  return h;
}

describe("csrf helpers", () => {
  test("mintCsrfToken + verifyCsrfToken round-trip with matching sessionId", () => {
    const token = mintCsrfToken(SECRET, "user-123", {},);
    expect(typeof token,).toBe("string",);
    expect(token.length,).toBeGreaterThan(20,);
    expect(verifyCsrfToken(SECRET, token, "user-123",),).toBe(true,);
  });

  test("verifyCsrfToken rejects token bound to a different sessionId", () => {
    const token = mintCsrfToken(SECRET, "user-a", {},);
    expect(verifyCsrfToken(SECRET, token, "user-b",),).toBe(false,);
  });

  test("verifyCsrfToken rejects token signed with a different secret", () => {
    const token = mintCsrfToken(SECRET, "user-x", {},);
    expect(verifyCsrfToken(ALT_SECRET, token, "user-x",),).toBe(false,);
  });

  test("verifyCsrfToken rejects empty input", () => {
    expect(verifyCsrfToken(SECRET, "", "user-x",),).toBe(false,);
  });

  test("verifyCsrfToken rejects malformed token", () => {
    expect(verifyCsrfToken(SECRET, "not-a-token", "user-x",),).toBe(false,);
  });
});

describe("readCsrfCookie", () => {
  test("extracts the cookie when present in a single-cookie header", () => {
    expect(readCsrfCookie(`${CSRF_COOKIE}=abc.def`,),).toBe("abc.def",);
  });

  test("extracts the cookie when preceded by another cookie", () => {
    expect(readCsrfCookie("session=xyz; csrf_token=tok123; lang=en",),).toBe("tok123",);
  });

  test("extracts the cookie when it is the first pair", () => {
    expect(readCsrfCookie("csrf_token=only; session=xyz",),).toBe("only",);
  });

  test("returns null when the cookie is absent", () => {
    expect(readCsrfCookie("session=xyz",),).toBeNull();
    expect(readCsrfCookie("",),).toBeNull();
    expect(readCsrfCookie(null,),).toBeNull();
  });
});

describe("buildCsrfCookie + resolveCookieSecure", () => {
  test("emits SameSite=Lax + Path=/ + Max-Age + token", () => {
    const cookie = buildCsrfCookie("tok-1", { secure: false, maxAgeSecs: 60, },);
    expect(cookie,).toContain(`${CSRF_COOKIE}=tok-1`,);
    expect(cookie,).toContain("Path=/",);
    expect(cookie,).toContain("Max-Age=60",);
    expect(cookie,).toContain("SameSite=Lax",);
    expect(cookie,).not.toContain("HttpOnly",);
    expect(cookie,).not.toContain("Secure",);
  });

  test("emits Secure when secure=true", () => {
    const cookie = buildCsrfCookie("tok-2", { secure: true, maxAgeSecs: 60, },);
    expect(cookie,).toContain("Secure",);
  });

  test("resolveCookieSecure follows the override matrix", () => {
    expect(resolveCookieSecure(true, false,),).toBe(true,);
    expect(resolveCookieSecure(false, true,),).toBe(false,);
    expect(resolveCookieSecure(undefined, true,),).toBe(true,);
    expect(resolveCookieSecure(undefined, false,),).toBe(false,);
  });
});

describe("cookie Secure decision matrix (shared with ll_token)", () => {
  const d = { ok: true, cookieToIssue: "tok", } as const;
  const opts = { secret: SECRET, enabled: true, };

  beforeEach(() => {
    configureCookieTls(false,);
  },);

  afterEach(() => {
    configureCookieTls(false,);
  },);

  test("TLS configured, no override → Secure on both paths", () => {
    configureCookieTls(true,);
    expect(resolveCookieSecure(undefined, false,),).toBe(true,);
    expect(cookieForDecision(d, opts,),).toContain("Secure",);
  });

  test("TLS off, no override, non-production → no Secure", () => {
    expect(resolveCookieSecure(undefined, false,),).toBe(false,);
    expect(cookieForDecision(d, opts,),).not.toContain("Secure",);
  });

  test("explicit true wins with TLS off", () => {
    expect(resolveCookieSecure(true, false,),).toBe(true,);
    expect(cookieForDecision(d, { ...opts, cookieSecureOverride: true, },),).toContain("Secure",);
  });

  test("explicit false wins with TLS configured", () => {
    configureCookieTls(true,);
    expect(resolveCookieSecure(false, true,),).toBe(false,);
    expect(cookieForDecision(d, { ...opts, cookieSecureOverride: false, },),).not.toContain("Secure",);
  });

  test("NODE_ENV production default unchanged with TLS off", () => {
    expect(resolveCookieSecure(undefined, true,),).toBe(true,);
    expect(cookieForDecision(d, { ...opts, cookieSecureInProd: true, },),).toContain("Secure",);
  });
});

describe("readCookieSecureOverrideFromEnv", () => {
  // The mapping src/elysia-app.ts uses to wire LL_COOKIE_SECURE into
  // csrfOpts.cookieSecureOverride. Without this, the CSRF cookie's Secure
  // flag could not be turned off via env (and would diverge from the
  // ll_token cookie's Secure flag, set in routes/auth/shared.ts).
  test('LL_COOKIE_SECURE="true" → true', () => {
    expect(readCookieSecureOverrideFromEnv("true",),).toBe(true,);
  });

  test('LL_COOKIE_SECURE="false" → false', () => {
    expect(readCookieSecureOverrideFromEnv("false",),).toBe(false,);
  });

  test("unset → undefined (defer to NODE_ENV default)", () => {
    expect(readCookieSecureOverrideFromEnv(undefined,),).toBeUndefined();
  });

  test('unrecognized ("1", "yes", "") → undefined', () => {
    expect(readCookieSecureOverrideFromEnv("1",),).toBeUndefined();
    expect(readCookieSecureOverrideFromEnv("yes",),).toBeUndefined();
    expect(readCookieSecureOverrideFromEnv("",),).toBeUndefined();
  });

  test("case-sensitive: TRUE ≠ true (mirrors auth cookie helper)", () => {
    expect(readCookieSecureOverrideFromEnv("TRUE",),).toBeUndefined();
    expect(readCookieSecureOverrideFromEnv("True",),).toBeUndefined();
  });
});

describe("decideCsrf — disabled mode", () => {
  const opts = { secret: SECRET, enabled: false, };

  test("passes through any unsafe request when disabled", () => {
    const headers = makeHeaders({ cookie: `${CSRF_COOKIE}=bogus`, },);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/foo",
      headers,
      sessionId: "u",
      requestId: "r-1",
    },);

    expect(d.ok,).toBe(true,);
    expect(d.cookieToIssue,).toBeNull();
  });
});

describe("decideCsrf — safe methods (issuance path)", () => {
  const opts = { secret: SECRET, enabled: true, };

  test("an anonymous GET issues no token: a per-request binding can never verify later", () => {
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "GET",
      routePattern: "/api/whoami",
      headers,
      sessionId: null,
      requestId: "req-abc",
    },);

    expect(d.ok,).toBe(true,);
    // No session and no solo user: there is no stable binding, so a minted
    // token could never verify on a later request.
    expect(d.cookieToIssue,).toBeNull();
  });

  test("first GET with authenticated session mints a token bound to sessionId", () => {
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "GET",
      routePattern: "/api/whoami",
      headers,
      sessionId: "user-42",
      requestId: "req-abc",
    },);

    expect(d.ok,).toBe(true,);
    expect(d.cookieToIssue,).not.toBeNull();
    // Token must verify against the same sessionId
    expect(verifyCsrfToken(SECRET, d.cookieToIssue!, "user-42",),).toBe(true,);
    expect(verifyCsrfToken(SECRET, d.cookieToIssue!, "user-other",),).toBe(false,);
  });

  test("subsequent GET with valid existing cookie is a no-op (no re-issuance)", () => {
    const sessionId = "user-77";
    const existing = mintCsrfToken(SECRET, sessionId, {},);
    const headers = makeHeaders({ cookie: `${CSRF_COOKIE}=${existing}`, },);
    const d = decideCsrf(opts, {
      method: "GET",
      routePattern: "/api/whoami",
      headers,
      sessionId,
      requestId: "req-xyz",
    },);

    expect(d.ok,).toBe(true,);
    expect(d.cookieToIssue,).toBeNull();
  });

  test("GET with stale cookie (wrong binding) re-issues", () => {
    const stale = mintCsrfToken(SECRET, "old-session", {},);
    const headers = makeHeaders({ cookie: `${CSRF_COOKIE}=${stale}`, },);
    const d = decideCsrf(opts, {
      method: "GET",
      routePattern: "/api/whoami",
      headers,
      sessionId: "new-session",
      requestId: "req-xyz",
    },);

    expect(d.ok,).toBe(true,);
    expect(d.cookieToIssue,).not.toBeNull();
    expect(d.cookieToIssue,).not.toBe(stale,);
  });
});

describe("decideCsrf — unsafe methods (verification path)", () => {
  const opts = { secret: SECRET, enabled: true, };

  test("POST with valid header + matching cookie bound to session passes", () => {
    const sessionId = "user-1";
    const token = mintCsrfToken(SECRET, sessionId, {},);
    const headers = makeHeaders({
      [CSRF_HEADER]: token,
      cookie: `${CSRF_COOKIE}=${token}`,
    },);

    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/chats",
      headers,
      sessionId,
      requestId: "req-1",
    },);

    expect(d.ok,).toBe(true,);
  });

  test("POST with header but no cookie FAILS (double-submit requires both halves)", () => {
    const sessionId = "user-2";
    const token = mintCsrfToken(SECRET, sessionId, {},);
    const headers = makeHeaders({ [CSRF_HEADER]: token, },);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/chats",
      headers,
      sessionId,
      requestId: "req-2",
    },);

    expect(d.ok,).toBe(false,);
  });

  test("POST with cookie but no header FAILS (double-submit requires both halves)", () => {
    const sessionId = "user-2b";
    const token = mintCsrfToken(SECRET, sessionId, {},);
    const headers = makeHeaders({ cookie: `${CSRF_COOKIE}=${token}`, },);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/chats",
      headers,
      sessionId,
      requestId: "req-2b",
    },);

    expect(d.ok,).toBe(false,);
  });

  test("POST with mismatched header and cookie fails", () => {
    const sessionId = "user-3";
    const a = mintCsrfToken(SECRET, sessionId, {},);
    const b = mintCsrfToken(SECRET, sessionId, {},);
    const headers = makeHeaders({
      [CSRF_HEADER]: a,
      cookie: `${CSRF_COOKIE}=${b}`,
    },);

    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/chats",
      headers,
      sessionId,
      requestId: "req-3",
    },);

    expect(d.ok,).toBe(false,);
  });

  test("POST with token bound to wrong sessionId fails", () => {
    const token = mintCsrfToken(SECRET, "user-other", {},);
    const headers = makeHeaders({ [CSRF_HEADER]: token, },);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/chats",
      headers,
      sessionId: "user-self",
      requestId: "req-4",
    },);

    expect(d.ok,).toBe(false,);
  });

  test("POST with no token at all fails", () => {
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/chats",
      headers,
      sessionId: "user-x",
      requestId: "req-5",
    },);

    expect(d.ok,).toBe(false,);
  });

  test("POST with empty header fails", () => {
    const headers = makeHeaders({ [CSRF_HEADER]: "", },);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/chats",
      headers,
      sessionId: "user-x",
      requestId: "req-6",
    },);

    expect(d.ok,).toBe(false,);
  });

  test("unauthenticated POST (no sessionId yet) passes with both header + cookie bound to anonymous::<requestId>", () => {
    const token = mintCsrfToken(SECRET, "anonymous::req-7", {},);
    const headers = makeHeaders({
      [CSRF_HEADER]: token,
      cookie: `${CSRF_COOKIE}=${token}`,
    },);

    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/foo",
      headers,
      sessionId: null,
      requestId: "req-7",
    },);

    expect(d.ok,).toBe(true,);
  });

  test("unauthenticated POST with token from a different requestId fails", () => {
    const token = mintCsrfToken(SECRET, "anonymous::req-attacker", {},);
    const headers = makeHeaders({ [CSRF_HEADER]: token, },);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/foo",
      headers,
      sessionId: null,
      requestId: "req-victim",
    },);

    expect(d.ok,).toBe(false,);
  });

  test("solo POST (sessionId null + userId set) verifies userId-bound token across requestIds", () => {
    const token = mintCsrfToken(SECRET, "solo::solo-user-1", {},);
    const headers = makeHeaders({
      [CSRF_HEADER]: token,
      cookie: `${CSRF_COOKIE}=${token}`,
    },);

    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/foo",
      headers,
      sessionId: null,
      userId: "solo-user-1",
      requestId: "req-different",
    },);

    expect(d.ok,).toBe(true,);
  });

  test("solo GET (sessionId null + userId set) mints a userId-bound token", () => {
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "GET",
      routePattern: "/api/foo",
      headers,
      sessionId: null,
      userId: "solo-user-1",
      requestId: "req-get-1",
    },);

    expect(d.cookieToIssue,).not.toBeNull();
    expect(verifyCsrfToken(SECRET, d.cookieToIssue as string, "solo::solo-user-1",),).toBe(true,);
  });
});

describe("decideCsrf — exempt routes (auth POSTs)", () => {
  const opts = { secret: SECRET, enabled: true, };

  test("POST /api/auth/login skips verification (no token required)", () => {
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/auth/login",
      headers,
      sessionId: null,
      requestId: "req-login-1",
    },);

    expect(d.ok,).toBe(true,);
    // An anonymous exempt request issues no token: the session-minting route
    // has no session yet, so any token would be bound to a per-request id
    // that can never verify on the next request.
    expect(d.cookieToIssue,).toBeNull();
  });

  test("POST /api/auth/register skips verification", () => {
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/auth/register",
      headers,
      sessionId: null,
      requestId: "req-reg-1",
    },);

    expect(d.ok,).toBe(true,);
  });

  test("POST /api/demo-login skips verification", () => {
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/demo-login",
      headers,
      sessionId: null,
      requestId: "req-demo-1",
    },);

    expect(d.ok,).toBe(true,);
  });

  test("POST /api/auth/logout REQUIRES CSRF (not exempt anymore)", () => {
    // logout used to be CSRF-exempt under the rationale that the JWT cookie
    // carries its own proof. That rationale defeats CSRF: an attacker page
    // can force a logout cross-origin because the cookie is auto-attached.
    // Logout is now treated like any other unsafe method.
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/auth/logout",
      headers,
      sessionId: "user-logout",
      requestId: "req-logout-1",
    },);

    expect(d.ok,).toBe(false,);
  });

  test("POST /api/auth/logout passes with both header + cookie", () => {
    const sessionId = "user-logout-ok";
    const token = mintCsrfToken(SECRET, sessionId, {},);
    const headers = makeHeaders({
      [CSRF_HEADER]: token,
      cookie: `${CSRF_COOKIE}=${token}`,
    },);

    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/auth/logout",
      headers,
      sessionId,
      requestId: "req-logout-ok",
    },);

    expect(d.ok,).toBe(true,);
  });

  test("POST /api/v1/auth/login skips verification (v1 exempt)", () => {
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/v1/auth/login",
      headers,
      sessionId: null,
      requestId: "req-v1-login-1",
    },);

    expect(d.ok,).toBe(true,);
    // No session yet: no stable binding, so no token is issued.
    expect(d.cookieToIssue,).toBeNull();
  });

  test("POST /api/v1/auth/register skips verification (v1 exempt)", () => {
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/v1/auth/register",
      headers,
      sessionId: null,
      requestId: "req-v1-reg-1",
    },);

    expect(d.ok,).toBe(true,);
  });

  test("POST /api/v1/demo-login skips verification (v1 exempt)", () => {
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/v1/demo-login",
      headers,
      sessionId: null,
      requestId: "req-v1-demo-1",
    },);

    expect(d.ok,).toBe(true,);
  });

  test("POST /api/v1/telemetry/event skips verification (v1 exempt)", () => {
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/v1/telemetry/event",
      headers,
      sessionId: "user-telemetry",
      requestId: "req-v1-telemetry-1",
    },);

    expect(d.ok,).toBe(true,);
  });

  test("POST /api/v1/auth/logout REQUIRES CSRF (v1 logout not exempt)", () => {
    const headers = makeHeaders({},);
    const d = decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/v1/auth/logout",
      headers,
      sessionId: "user-v1-logout",
      requestId: "req-v1-logout-1",
    },);

    expect(d.ok,).toBe(false,);
  });
});

describe("decideCsrf — method matrix", () => {
  const opts = { secret: SECRET, enabled: true, };

  for (const method of ["PUT", "PATCH", "DELETE",] as const) {
    test(`${method} requires CSRF token`, () => {
      const headers = makeHeaders({},);
      const d = decideCsrf(opts, {
        method,
        routePattern: "/api/resource/1",
        headers,
        sessionId: "user-m",
        requestId: "req-m",
      },);

      expect(d.ok,).toBe(false,);
    });

    test(`${method} passes with valid token (both header AND cookie)`, () => {
      const sessionId = "user-m-pass";
      const token = mintCsrfToken(SECRET, sessionId, {},);
      // Double-submit cookie: both the header AND the cookie must be
      // present and equal. Sending only one half now fails.
      const headers = makeHeaders({
        [CSRF_HEADER]: token,
        cookie: `${CSRF_COOKIE}=${token}`,
      },);

      const d = decideCsrf(opts, {
        method,
        routePattern: "/api/resource/1",
        headers,
        sessionId,
        requestId: "req-m-pass",
      },);

      expect(d.ok,).toBe(true,);
    });

    test(`${method} fails when only header is sent (cookie missing)`, () => {
      const sessionId = "user-m-half";
      const token = mintCsrfToken(SECRET, sessionId, {},);
      const headers = makeHeaders({ [CSRF_HEADER]: token, },);
      const d = decideCsrf(opts, {
        method,
        routePattern: "/api/resource/1",
        headers,
        sessionId,
        requestId: "req-m-half",
      },);

      expect(d.ok,).toBe(false,);
    });
  }
});

describe("cookieForDecision", () => {
  const baseOpts = { secret: SECRET, enabled: true, };

  test("returns null when decision has no cookieToIssue", () => {
    const d = { ok: true, cookieToIssue: null, };
    expect(cookieForDecision(d, baseOpts,),).toBeNull();
  });

  test("emits Secure when override=true", () => {
    const d = { ok: true, cookieToIssue: "tok", };
    const cookie = cookieForDecision(d, { ...baseOpts, cookieSecureOverride: true, },);
    expect(cookie,).toContain("Secure",);
  });

  test("omits Secure when override=false", () => {
    const d = { ok: true, cookieToIssue: "tok", };
    const cookie = cookieForDecision(d, { ...baseOpts, cookieSecureOverride: false, cookieSecureInProd: true, },);
    expect(cookie,).not.toContain("Secure",);
  });

  test("follows cookieSecureInProd default when no override", () => {
    const d = { ok: true, cookieToIssue: "tok", };
    expect(cookieForDecision(d, { ...baseOpts, cookieSecureInProd: true, },),).toContain("Secure",);
    expect(cookieForDecision(d, { ...baseOpts, cookieSecureInProd: false, },),).not.toContain("Secure",);
  });

  test("derives prodDefault from NODE_ENV when cookieSecureInProd is unset", () => {
    // Save and restore NODE_ENV to keep the test hermetic.
    const saved = process.env["NODE_ENV"];
    const d = { ok: true, cookieToIssue: "tok", };
    try {
      process.env["NODE_ENV"] = "production";
      expect(cookieForDecision(d, { ...baseOpts, },),).toContain("Secure",);
      process.env["NODE_ENV"] = "development";
      expect(cookieForDecision(d, { ...baseOpts, },),).not.toContain("Secure",);
      process.env["NODE_ENV"] = "test";
      expect(cookieForDecision(d, { ...baseOpts, },),).not.toContain("Secure",);
    } finally {
      if (saved === undefined) {
        delete process.env["NODE_ENV"];
      } else {
        process.env["NODE_ENV"] = saved;
      }
    }
  });
});

describe("decideCsrf — logger integration", () => {
  test("emits a warn event when verification fails", () => {
    const warns: Array<{ event: string; ctx: unknown }> = [];
    const logger = {
      warn: (event: string, ctx: unknown,) => warns.push({ event, ctx, },),
    } as unknown as { warn: (e: string, c: unknown,) => void };

    const opts = { secret: SECRET, enabled: true, logger: logger as any, };
    const headers = makeHeaders({},);
    decideCsrf(opts, {
      method: "POST",
      routePattern: "/api/foo",
      headers,
      sessionId: "u",
      requestId: "r",
    },);

    expect(warns.length,).toBeGreaterThanOrEqual(1,);
    expect(warns[0]?.event,).toMatch(/csrf\./,);
  });

  test("does not emit warns on safe-method issuance", () => {
    const warns: string[] = [];
    const logger = {
      warn: (event: string,) => warns.push(event,),
    } as unknown as { warn: (e: string,) => void };

    const opts = { secret: SECRET, enabled: true, logger: logger as any, };
    const headers = makeHeaders({},);
    decideCsrf(opts, {
      method: "GET",
      routePattern: "/api/foo",
      headers,
      sessionId: "u",
      requestId: "r",
    },);

    expect(warns,).toEqual([],);
  });
});

describe("decideCsrf — peer mesh POSTs with CSRF enabled", () => {
  const PSK = "mesh-psk-for-csrf-tests";
  const opts = { secret: SECRET, enabled: true, meshPsk: PSK, };
  const args = {
    method: "POST",
    routePattern: "/api/mesh-deliver",
    sessionId: null,
    requestId: "peer-request",
  };

  test("accepts the authenticated mesh bearer without a cookie token", async () => {
    const { meshBearerAuthorization, } = await import("../federation/mesh-proof");
    const decision = decideCsrf(opts, {
      ...args,
      headers: makeHeaders({ authorization: await meshBearerAuthorization(PSK,), },),
    },);

    expect(decision.ok,).toBe(true,);
    expect(decision.cookieToIssue,).toBeNull();
  });

  test("rejects an unauthenticated mesh POST even with a valid double-submit pair", async () => {
    const { meshBearerAuthorization, } = await import("../federation/mesh-proof");
    const token = mintCsrfToken(SECRET, `anonymous::${args.requestId}`, {},);
    const decision = decideCsrf(opts, {
      ...args,
      headers: makeHeaders({
        cookie: `${CSRF_COOKIE}=${token}`,
        [CSRF_HEADER]: token,
        authorization: await meshBearerAuthorization("wrong-psk",),
      },),
    },);

    expect(decision.ok,).toBe(false,);
  });

  test("a non-mesh bearer keeps the existing non-ambient credential skip", () => {
    const decision = decideCsrf(opts, {
      ...args,
      routePattern: "/api/foo",
      headers: makeHeaders({ authorization: "Bearer session-token", },),
    },);

    expect(decision.ok,).toBe(true,);
  });
});

describe("decideCsrf — instance-scoped CSRF token", () => {
  const originalInstance = process.env.LOOP_LORE_INSTANCE;

  afterEach(() => {
    if (originalInstance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
    else { process.env.LOOP_LORE_INSTANCE = originalInstance; }
  },);

  test("a token minted for one instance cannot verify on another", () => {
    process.env.LOOP_LORE_INSTANCE = "alpha";
    const token = mintCsrfToken(SECRET, "session-1", {},);
    expect(verifyCsrfToken(SECRET, token, "session-1",),).toBe(true,);

    process.env.LOOP_LORE_INSTANCE = "beta";
    expect(verifyCsrfToken(SECRET, token, "session-1",),).toBe(false,);
  });
});
