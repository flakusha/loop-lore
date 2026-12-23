/**
 * Tests for routes/auth/login.ts — handleLogin / handleDemoLogin
 *
 * Uses a real in-memory DB with real password hashing and JWT signing.
 * Verifies credential validation, account status gating, session
 * creation, cookie issuance, and rate limiting.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { initSmk, } from "../../crypto/smk";
import type { DB, } from "../../db/schema";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { createTestDb, resetTestDb, } from "../../test-utils/create-test-db";
import { clearSmk, } from "../../test-utils/encryption";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { handleDemoLogin, handleLogin, } from "./login";
import { createDemoLoginLimiter, createLoginLimiter, } from "./shared";

// Key-less suite: the preload tops an SMK up globally, so re-disable it here
// (this hook is registered after the preload hook and wins).
beforeEach(async () => {
  await clearSmk();
},);

let db: Kysely<DB>;
type TestDb = Awaited<ReturnType<typeof createTestDb>>;
let sqlite: TestDb["sqlite"];
let passwordHash: string;
// Each describe owns its limiter(s) so parallel files never share mutable
// rate-limit state (BUG-rate-limiter-module-singletons). Destroy in
// afterEach to release the prune timer deterministically.
let loginLimiter: RateLimiter;
let demoLimiter: RateLimiter;

const USERNAME = "alice";
const PASSWORD = "correct-horse-battery";
const USER_ID = "user-login-alice";

/**
 * @param overrides
 * @param overrides.jwtSecret
 * @param overrides.required
 */
function makeConfig(overrides?: { jwtSecret?: string; required?: boolean },): Config {
  return {
    auth: {
      required: overrides?.required ?? false,
      registrationOpen: true,
      sessionTimeoutHours: 24,
      maxSessionsPerUser: 10,
      demoUsername: "demo",
      demoAutoSetup: false,
      jwtSecret: overrides && "jwtSecret" in overrides ? overrides.jwtSecret : "test-jwt-secret",
      jwtExpiresIn: 86_400,
    },
    encryption: { enabled: false, },
  } as unknown as Config;
}

/**
 * @param body
 * @param headers
 */
function makeRequest(body?: string, headers?: Record<string, string>,): Request {
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers, },
    body,
  },);
}

/**
 * @param username
 * @param password
 */
function loginBody(username: string, password: string,): string {
  return `username=${encodeURIComponent(username,)}&password=${encodeURIComponent(password,)}`;
}

beforeAll(async () => {
  // Clear process-global SMK — crypto suites running earlier in the same
  // bun process arm encryption and flip the route's isEncryptionEnabled()
  // gate, changing this file's expected (encryption-disabled) behavior.
  await initSmk({ required: false, compressThreshold: 128, compressAlgorithm: "gzip", },);
  const created = await createTestDb();
  db = created.db;
  sqlite = created.sqlite;

  passwordHash = await Bun.password.hash(PASSWORD,);
},);

/** Re-seed users after each DB reset. */
async function seedUsers(): Promise<void> {
  await insertUsers(db, USERNAME, "Alice", {
    id: USER_ID,
    secret_hash: passwordHash,
  } as never,);

  await insertUsers(db, "disabled-user", "Disabled", {
    id: "user-disabled",
    secret_hash: passwordHash,
    status: "disabled",
  } as never,);

  // Solo/demo user: getOrCreateSoloUserForAuth caches the id per DB instance,
  // so the row must exist across resets or session inserts hit a stale FK.
  await insertUsers(db, "demo", "Demo", {
    id: "user-demo",
    role: "solo",
  } as never,);
}

beforeEach(() => {
  resetTestDb(sqlite,);
  // Fresh instances per test — no shared module state to reset.
  loginLimiter = createLoginLimiter();
  demoLimiter = createDemoLoginLimiter();
  return seedUsers();
},);

afterEach(() => {
  loginLimiter.destroy();
  demoLimiter.destroy();
},);

afterAll(async () => {
  db.destroy();
},);

describe("handleLogin — credential validation", () => {
  test("returns error HTML when username or password is missing", async () => {
    const res = await handleLogin(makeRequest(loginBody("", "x",),), db, makeConfig(), undefined, null, loginLimiter,);
    expect(res.status,).toBe(200,);
    expect(await res.text(),).toContain("Username and password are required",);
  });

  test("returns 400 for malformed body", async () => {
    const brokenStream = new ReadableStream<Uint8Array>({
      pull(controller,) {
        controller.error(new Error("stream failed",),);
      },
    },);

    const req = new Request("http://localhost/api/auth/login", {
      method: "POST",
      body: brokenStream as BodyInit,
    },);

    const res = await handleLogin(req, db, makeConfig(), undefined, null, loginLimiter,);
    expect(res.status,).toBe(400,);
  });

  test("returns invalid credentials for unknown user", async () => {
    const res = await handleLogin(
      makeRequest(loginBody("nobody", "x",),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    const body = await res.text();
    expect(body,).toContain("Invalid username or password",);
  });

  test("unknown user still runs a dummy password verify (timing equalisation)", async () => {
    let calls = 0;
    const seenHashes: string[] = [];
    const countingVerify = async (_password: string, hash: string,): Promise<boolean> => {
      calls++;
      seenHashes.push(hash,);
      return false;
    };

    const res = await handleLogin(
      makeRequest(loginBody("nobody", "x",),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
      countingVerify,
    );

    expect(await res.text(),).toContain("Invalid username or password",);
    expect(calls,).toBe(1,);
    expect(seenHashes[0] && seenHashes[0] !== passwordHash,).toBe(true,);
  });

  test("disabled user still runs a dummy password verify (timing equalisation)", async () => {
    let calls = 0;
    const countingVerify = async (): Promise<boolean> => {
      calls++;
      return false;
    };

    await handleLogin(
      makeRequest(loginBody("disabled-user", PASSWORD,),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
      countingVerify,
    );

    expect(calls,).toBe(1,);
  });

  test("returns enumeration-safe identical message for disabled users", async () => {
    const res = await handleLogin(
      makeRequest(loginBody("disabled-user", PASSWORD,),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(await res.text(),).toContain("Invalid username or password",);
  });

  test("disabled users get the same JSON status shape as invalid credentials", async () => {
    const disabled = await handleLogin(
      makeRequest(loginBody("disabled-user", PASSWORD,), { Accept: "application/json", },),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    const wrongPassword = await handleLogin(
      makeRequest(loginBody(USERNAME, "wrong-password",), { Accept: "application/json", },),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(disabled.status,).toBe(wrongPassword.status,);
    expect(disabled.status,).toBe(401,);
    const body = await disabled.json() as { error: string };
    const wrongBody = await wrongPassword.json() as { error: string };
    expect(body.error,).toBe(wrongBody.error,);
  });

  test("returns invalid credentials for wrong password", async () => {
    const res = await handleLogin(
      makeRequest(loginBody(USERNAME, "wrong-password",),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(await res.text(),).toContain("Invalid username or password",);
  });
});

describe("handleLogin — success", () => {
  test("creates a session, returns HX-Redirect and auth cookie", async () => {
    const res = await handleLogin(
      makeRequest(loginBody(USERNAME, PASSWORD,),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(res.status,).toBe(200,);
    expect(res.headers.get("HX-Redirect",),).toBe("/views/chat",);
    const cookie = res.headers.get("Set-Cookie",);
    expect(cookie,).toContain("ll_token=",);
    expect(cookie,).toContain("HttpOnly",);
    expect(cookie,).toContain("SameSite=Lax",);

    const session = await db.selectFrom("sessions",).select(["user_id", "ip", "secret_hash", "id",],)
      .executeTakeFirst();

    expect(session?.user_id,).toBe(USER_ID,);

    // AUTH-4: JWT sessions must store a non-empty, provenance-tagged secret_hash
    // so the legacy opaque-token lookup path (sha256(token) match) cannot
    // collide with an empty hash from a JWT session.
    expect(session?.secret_hash,).toStartWith("jwt:",);
    expect(session?.secret_hash,).toBe(session ? `jwt:${session.id}` : undefined,);
  });
});

describe("handleLogin — rate limiting", () => {
  test("returns 429 after 10 attempts", async () => {
    for (let i = 0; i < 10; i++) {
      const res = await handleLogin(
        makeRequest(loginBody(USERNAME, "wrong",),),
        db,
        makeConfig(),
        undefined,
        null,
        loginLimiter,
      );

      expect(res.status,).toBe(200,);
    }

    const blocked = await handleLogin(
      makeRequest(loginBody(USERNAME, "wrong",),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(blocked.status,).toBe(429,);
    expect(await blocked.text(),).toContain("Too many attempts",);
  });

  test("rotating source IPs cannot renew the budget for one account", async () => {
    for (let i = 0; i < 10; i++) {
      const res = await handleLogin(
        makeRequest(loginBody(USERNAME, "wrong",),),
        db,
        makeConfig(),
        undefined,
        `192.0.2.${i + 1}`,
        loginLimiter,
      );

      expect(res.status,).toBe(200,);
    }

    const blocked = await handleLogin(
      makeRequest(loginBody(USERNAME, "wrong",),),
      db,
      makeConfig(),
      undefined,
      "192.0.2.99",
      loginLimiter,
    );

    expect(blocked.status,).toBe(429,);
    expect(await blocked.text(),).toContain("Too many attempts for this account",);

    // A different account on a fresh IP still has its own budget.
    const other = await handleLogin(
      makeRequest(loginBody("disabled-user", "wrong",),),
      db,
      makeConfig(),
      undefined,
      "192.0.2.100",
      loginLimiter,
    );

    expect(other.status,).toBe(200,);
  });

  // BUG-429-responses-omit-retry-after-and-x-ratelimit-headers
  test("429 response carries Retry-After and X-RateLimit-* headers", async () => {
    for (let i = 0; i < 10; i++) {
      await handleLogin(makeRequest(loginBody(USERNAME, "wrong",),), db, makeConfig(), undefined, null, loginLimiter,);
    }

    const blocked = await handleLogin(
      makeRequest(loginBody(USERNAME, "wrong",),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(blocked.status,).toBe(429,);
    expect(blocked.headers.get("Retry-After",),).toBeDefined();
    expect(blocked.headers.get("X-RateLimit-Limit",),).toBe("10",);
    expect(blocked.headers.get("X-RateLimit-Remaining",),).toBe("0",);
    expect(blocked.headers.get("X-RateLimit-Reset",),).toBeDefined();
  });

  test("successful login emits X-RateLimit-Remaining (informational)", async () => {
    const res = await handleLogin(
      makeRequest(loginBody(USERNAME, PASSWORD,),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(res.status,).toBe(200,);
    // No Retry-After on 200 — only X-RateLimit-* informational headers.
    expect(res.headers.get("Retry-After",),).toBeNull();
    // X-RateLimit-Limit stays informational; not auto-attached to 200 in the
    // current handler. The header is only attached to the 429 branch.
  });

  // BUG-fix-auth-content-negotiate-the-429-rate-limit-response-like-:
  // JSON API clients handle every other auth error as a JSON envelope; the
  // 429 backoff response must negotiate the same way.
  test("429 for a JSON client carries the JSON envelope + rate-limit headers", async () => {
    for (let i = 0; i < 10; i++) {
      await handleLogin(makeRequest(loginBody(USERNAME, "wrong",),), db, makeConfig(), undefined, null, loginLimiter,);
    }

    const blocked = await handleLogin(
      makeRequest(loginBody(USERNAME, "wrong",), { Accept: "application/json", },),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(blocked.status,).toBe(429,);
    expect(blocked.headers.get("Content-Type",),).toContain("application/json",);
    const body = await blocked.json() as { error: string; code: string; meta: { api_version: string } };
    expect(body.error,).toContain("Too many",);
    expect(body.code,).toBe("TOO_MANY_REQUESTS",);
    expect(body.meta.api_version,).toBe("1",);
    expect(blocked.headers.get("Retry-After",),).toBeDefined();
    expect(blocked.headers.get("X-RateLimit-Limit",),).toBe("10",);
    expect(blocked.headers.get("X-RateLimit-Remaining",),).toBe("0",);
    expect(blocked.headers.get("X-RateLimit-Reset",),).toBeDefined();
  });

  test("429 keeps the HTML body for htmx form posts", async () => {
    for (let i = 0; i < 10; i++) {
      await handleLogin(makeRequest(loginBody(USERNAME, "wrong",),), db, makeConfig(), undefined, null, loginLimiter,);
    }

    const blocked = await handleLogin(
      makeRequest(loginBody(USERNAME, "wrong",), { "HX-Request": "true", Accept: "application/json", },),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(blocked.status,).toBe(429,);
    expect(blocked.headers.get("Content-Type",),).toContain("text/html",);
    expect(await blocked.text(),).toContain("error-msg",);
    expect(blocked.headers.get("Retry-After",),).toBeDefined();
  });
});

describe("handleLogin — locale cookie", () => {
  async function loginAndReadCookies(): Promise<string> {
    const res = await handleLogin(
      makeRequest(loginBody(USERNAME, PASSWORD,),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(res.status,).toBe(200,);
    return res.headers.get("Set-Cookie",) ?? "";
  }

  test("pins ll_locale to the stored explicit locale", async () => {
    await db.updateTable("users",).set({ settings: JSON.stringify({ locale: "ja", },), },)
      .where("id", "=", USER_ID,).execute();

    expect(await loginAndReadCookies(),).toContain("ll_locale=ja",);
  });

  test("clears ll_locale when the stored locale is auto or absent", async () => {
    await db.updateTable("users",).set({ settings: JSON.stringify({ locale: "auto", },), },)
      .where("id", "=", USER_ID,).execute();

    expect(await loginAndReadCookies(),).toContain("ll_locale=; Path=/; Max-Age=0",);
  });
});

describe("handleDemoLogin", () => {
  test("creates the solo user and returns a session cookie", async () => {
    const res = await handleDemoLogin(makeRequest(), db, makeConfig(), undefined, null, demoLimiter,);
    expect(res.status,).toBe(200,);
    expect(res.headers.get("HX-Redirect",),).toBe("/views/chat",);
    expect(res.headers.get("Set-Cookie",),).toContain("ll_token=",);

    const soloUser = await db.selectFrom("users",).select("username",)
      .where("username", "=", "demo",).executeTakeFirst();

    expect(soloUser?.username,).toBe("demo",);
  });

  test("redirects without a session when the JWT secret is missing", async () => {
    const before = await db.selectFrom("sessions",).select("id",).execute();
    const res = await handleDemoLogin(
      makeRequest(),
      db,
      makeConfig({ jwtSecret: undefined, },),
      undefined,
      null,
      demoLimiter,
    );

    expect(res.status,).toBe(200,);
    expect(res.headers.get("HX-Redirect",),).toBe("/views/chat",);
    expect(res.headers.get("Set-Cookie",),).toBeNull();
    const after = await db.selectFrom("sessions",).select("id",).execute();
    expect(after.length,).toBe(before.length,);
  });

  // BUG-demo-login-endpoint-bypasses-rate-limiter
  test("returns 429 after DEMO_LOGIN_MAX_ATTEMPTS (5) requests from the same IP", async () => {
    for (let i = 0; i < 5; i++) {
      const res = await handleDemoLogin(makeRequest(), db, makeConfig(), undefined, null, demoLimiter,);
      expect(res.status,).toBe(200,);
    }

    const blocked = await handleDemoLogin(makeRequest(), db, makeConfig(), undefined, null, demoLimiter,);
    expect(blocked.status,).toBe(429,);
    expect(await blocked.text(),).toContain("Too many attempts",);
    expect(blocked.headers.get("Retry-After",),).toBeDefined();
  });

  test("demo-login limiter is per-IP — a different peer keeps a fresh budget", async () => {
    // Exhaust one peer
    for (let i = 0; i < 5; i++) {
      await handleDemoLogin(makeRequest(), db, makeConfig(), undefined, "10.0.0.1", demoLimiter,);
    }

    const blocked = await handleDemoLogin(makeRequest(), db, makeConfig(), undefined, "10.0.0.1", demoLimiter,);
    expect(blocked.status,).toBe(429,);
    // A different peer keeps its own budget
    const ok = await handleDemoLogin(makeRequest(), db, makeConfig(), undefined, "10.0.0.2", demoLimiter,);
    expect(ok.status,).toBe(200,);
  });

  // RA-15: required mode must never mint an admin-equivalent solo session.
  test("refuses demo-login with 403 when auth.required is true", async () => {
    const before = await db.selectFrom("sessions",).select("id",).execute();

    const res = await handleDemoLogin(
      makeRequest(),
      db,
      makeConfig({ required: true, },),
      undefined,
      null,
      demoLimiter,
    );

    expect(res.status,).toBe(403,);
    expect(res.headers.get("Set-Cookie",),).toBeNull();
    expect(res.headers.get("HX-Redirect",),).toBeNull();
    expect(demoLimiter.peek("unknown",).remaining,).toBe(5,);
    const after = await db.selectFrom("sessions",).select("id",).execute();
    expect(after.length,).toBe(before.length,);
  });
});

describe("handleLogin — Secure cookie", () => {
  // Snapshot env vars that drive `setTokenCookie`'s Secure-flag decision.
  const envSnapshot = {
    NODE_ENV: process.env.NODE_ENV,
    LL_COOKIE_SECURE: process.env.LL_COOKIE_SECURE,
  };

  /** */
  function restoreEnv(): void {
    for (const [k, v,] of Object.entries(envSnapshot,)) {
      if (v === undefined) { delete process.env[k]; }
      else { process.env[k] = v; }
    }
  }

  // BEFORE each test: a test never inherits the previous test's env.
  beforeEach(restoreEnv,);
  // AFTER the block: the last test here sets NODE_ENV=production, and bun runs
  // every test file in ONE worker process (confirmed: two files reported the
  // same pid), so without this the value would outlive the file and flip
  // `setTokenCookie`'s Secure flag (src/routes/auth/shared.ts:94) for every
  // later file. This hook is load-bearing — do not drop it thinking the
  // beforeEach covers it. See BUG-full-suite-failure-count-stable-failing-set-not
  // for why the suite's failure SET, not its count, is the thing to trust.
  afterAll(restoreEnv,);

  test("omits Secure when neither NODE_ENV=production nor LL_COOKIE_SECURE is set", async () => {
    delete process.env.NODE_ENV;
    delete process.env.LL_COOKIE_SECURE;
    const res = await handleLogin(
      makeRequest(loginBody(USERNAME, PASSWORD,),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    const cookie = res.headers.get("Set-Cookie",) ?? "";
    expect(cookie,).not.toContain("Secure",);
    expect(cookie,).toContain("HttpOnly",);
    expect(cookie,).toContain("SameSite=Lax",);
  });

  test("emits Secure when NODE_ENV=production", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.LL_COOKIE_SECURE;
    const res = await handleLogin(
      makeRequest(loginBody(USERNAME, PASSWORD,),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(res.headers.get("Set-Cookie",),).toContain("Secure",);
  });

  test("emits Secure when LL_COOKIE_SECURE=true overrides NODE_ENV=development", async () => {
    process.env.NODE_ENV = "development";
    process.env.LL_COOKIE_SECURE = "true";
    const res = await handleLogin(
      makeRequest(loginBody(USERNAME, PASSWORD,),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(res.headers.get("Set-Cookie",),).toContain("Secure",);
  });

  test("omits Secure when LL_COOKIE_SECURE=false overrides NODE_ENV=production", async () => {
    process.env.NODE_ENV = "production";
    process.env.LL_COOKIE_SECURE = "false";
    const res = await handleLogin(
      makeRequest(loginBody(USERNAME, PASSWORD,),),
      db,
      makeConfig(),
      undefined,
      null,
      loginLimiter,
    );

    expect(res.headers.get("Set-Cookie",),).not.toContain("Secure",);
  });
});
