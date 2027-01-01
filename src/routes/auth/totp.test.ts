// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TOTP factor route tests through the mounted protected barrel: enroll
 * returns the secret once, confirm returns recovery codes (never the
 * secret), verify elevates with `amr: ["mfa-totp"]`, and enumeration
 * lists the factor without secret material.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { base32Decode, totp, } from "../../auth/factors/totp";
import { verifyJwt, } from "../../auth/jwt";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createRateLimiter, } from "../../middleware/rate-limit";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { authProtectedRoutes, } from "./index";
import { createEnrollLimiter, createVerifyLimiter, } from "./shared";
import { handleTotpConfirmFactor, handleTotpEnrollFactor, handleTotpVerifyFactor, } from "./totp";
import { totpRoute, } from "./totp-routes";

/** JWT secret for session re-signing in these tests. */
const JWT_SECRET = "test-jwt-secret-must-be-at-least-32-chars";

/** Master secret TOTP secrets seal under in these tests. */
const ENCRYPTION_KEY = "test-totp-route-master-secret-0123";

let fixture: TestDb | undefined;
let db: Kysely<DB>;

/** Minimal request-handling surface shared by the mounted test app. */
type TestApp = { handle(request: Request,): Promise<Response> };

/** Mount the protected barrel for `userId` with isolated limiters. */
function identifiedApp(userId: string,): TestApp {
  return new Elysia()
    .derive(() => ({ userId, sessionId: `sess-${userId}`, userRole: "user", }))
    .use(authProtectedRoutes({
      database: db,
      config: {
        auth: { jwtSecret: JWT_SECRET, jwtExpiresIn: 86_400, },
        byoKey: { enabled: true, encryptionKey: ENCRYPTION_KEY, },
      } as never,
      limiters: { enrollLimiter: createEnrollLimiter(), verifyLimiter: createVerifyLimiter(), },
    }, "/api",),);
}

/** POST a JSON body to `path` through the mounted app. */
function post(app: TestApp, path: string, body: unknown,): Promise<Response> {
  return app.handle(
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

/** Read the JWT minted by a Set-Cookie header. */
function tokenFrom(res: Response,): string {
  const cookie = res.headers.get("Set-Cookie",) ?? "";
  return cookie.split(";",)[0]?.split("=",)[1] ?? "";
}

beforeEach(async () => {
  fixture = await createTestDb();
  db = fixture.db;
},);

afterEach(async () => {
  if (fixture) {
    await destroyTestDb(fixture,);
    fixture = undefined;
  }
},);

describe("TOTP factor routes", () => {
  test("enroll -> confirm -> verify elevates the session; secret appears only at enroll", async () => {
    const userId = await insertUsers(db, "totp-route-user", "TOTP Route",);
    const app = identifiedApp(userId,);

    const enrollRes = await post(app, "/api/auth/factors/totp/enroll", {},);
    expect(enrollRes.status,).toBe(200,);
    const enrolled = await enrollRes.json() as { factorId: string; secret: string; otpauthUri: string };
    expect(enrolled.factorId,).toBeTypeOf("string",);
    expect(enrolled.secret,).toMatch(/^[A-Z2-7]+$/,);
    expect(enrolled.otpauthUri.startsWith("otpauth://totp/",),).toBe(true,);

    const codeNow = (): string => totp(base32Decode(enrolled.secret,), Date.now(),);

    const wrongConfirm = await post(app, "/api/auth/factors/totp/confirm", {
      factorId: enrolled.factorId,
      code: totp(base32Decode(enrolled.secret,), Date.now() + 600_000,),
    },);

    expect(wrongConfirm.status,).toBe(401,);

    const confirmRes = await post(app, "/api/auth/factors/totp/confirm", {
      factorId: enrolled.factorId,
      code: codeNow(),
    },);

    expect(confirmRes.status,).toBe(200,);
    const confirmText = await confirmRes.text();
    expect(confirmText,).not.toContain(enrolled.secret,);
    const confirmed = JSON.parse(confirmText,) as { verified: boolean; recoveryCodes: string[] };
    expect(confirmed.verified,).toBe(true,);
    expect(confirmed.recoveryCodes,).toHaveLength(10,);

    const verifyRes = await post(app, "/api/auth/factors/totp/verify", {
      factorId: enrolled.factorId,
      code: totp(base32Decode(enrolled.secret,), Date.now() + 30_000,),
      purpose: "stepup",
    },);

    expect(verifyRes.status,).toBe(200,);
    const decoded = await verifyJwt({ secret: JWT_SECRET, token: tokenFrom(verifyRes,), },);
    expect(decoded.valid,).toBe(true,);
    if (!decoded.valid) { throw new Error("minted token failed verification",); }
    expect(decoded.payload.amr,).toEqual(["mfa-totp",],);
    expect(decoded.payload.sub,).toBe(userId,);
  });

  test("reused code is refused and disable needs a valid code", async () => {
    const userId = await insertUsers(db, "totp-route-user", "TOTP Route",);
    const app = identifiedApp(userId,);
    const enrolled = await (await post(app, "/api/auth/factors/totp/enroll", {},)).json() as {
      factorId: string;
      secret: string;
    };

    const codeAt = (offsetMs: number,): string => totp(base32Decode(enrolled.secret,), Date.now() + offsetMs,);

    const confirmed = await (await post(app, "/api/auth/factors/totp/confirm", {
      factorId: enrolled.factorId,
      code: codeAt(0,),
    },)).json() as { recoveryCodes: string[] };

    const stepCode = codeAt(30_000,);
    const first = await post(app, "/api/auth/factors/totp/verify", {
      factorId: enrolled.factorId,
      code: stepCode,
      purpose: "login",
    },);

    expect(first.status,).toBe(200,);

    const replay = await post(app, "/api/auth/factors/totp/verify", {
      factorId: enrolled.factorId,
      code: stepCode,
      purpose: "login",
    },);

    expect(replay.status,).toBe(401,);

    const refusedDisable = await post(app, "/api/auth/factors/totp/verify", {
      factorId: enrolled.factorId,
      code: codeAt(600_000,),
      purpose: "disable",
    },);

    expect(refusedDisable.status,).toBe(401,);

    const recovery = confirmed.recoveryCodes[0] as string;
    const disabled = await post(app, "/api/auth/factors/totp/verify", {
      factorId: enrolled.factorId,
      code: recovery,
      purpose: "disable",
    },);

    expect(disabled.status,).toBe(200,);
    expect(await db.selectFrom("auth_factors",).selectAll().execute(),).toHaveLength(0,);
  });

  test("unconfirmed factor is not honoured at verify", async () => {
    const userId = await insertUsers(db, "totp-route-user", "TOTP Route",);
    const app = identifiedApp(userId,);
    const enrolled = await (await post(app, "/api/auth/factors/totp/enroll", {},)).json() as {
      factorId: string;
      secret: string;
    };

    const res = await post(app, "/api/auth/factors/totp/verify", {
      factorId: enrolled.factorId,
      code: totp(base32Decode(enrolled.secret,), Date.now(),),
      purpose: "login",
    },);

    expect(res.status,).toBe(404,);
  });

  test("GET /auth/factors enumerates the totp factor without the secret", async () => {
    const userId = await insertUsers(db, "totp-route-user", "TOTP Route",);
    const app = identifiedApp(userId,);
    const enrolled = await (await post(app, "/api/auth/factors/totp/enroll", {},)).json() as {
      factorId: string;
      secret: string;
    };

    const res = await app.handle(new Request("http://localhost/api/auth/factors", { method: "GET", },),);
    expect(res.status,).toBe(200,);
    const text = await res.text();
    expect(text,).not.toContain(enrolled.secret,);
    const body = JSON.parse(text,) as { factors: Array<{ factorId: string; kind: string; verifiedAt: number | null }> };
    expect(body.factors,).toHaveLength(1,);
    expect(body.factors[0]?.factorId,).toBe(enrolled.factorId,);
    expect(body.factors[0]?.kind,).toBe("totp",);
    expect(body.factors[0]?.verifiedAt,).toBeNull();
  });
});

/** Config for direct handler calls, with an optional sealing-key override. */
function directConfig(encryptionKey: string = ENCRYPTION_KEY,): Config {
  return {
    auth: { jwtSecret: JWT_SECRET, jwtExpiresIn: 86_400, },
    byoKey: { enabled: true, encryptionKey, },
  } as never;
}

/** Exhausted limiter: one prior consume fills the whole budget. */
function exhaustedLimiter(key: string,): ReturnType<typeof createRateLimiter> {
  const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 1, },);
  limiter.consume(key,);
  return limiter;
}

describe("TOTP direct handlers", () => {
  test("enroll refuses anonymous, keyless and rate-limited callers", async () => {
    const userId = await insertUsers(db, "totp-direct", "Direct",);
    const base = { database: db, config: directConfig(), userId, sessionId: "sess-1", };

    expect((await handleTotpEnrollFactor({ ...base, userId: null, },)).status,).toBe(401,);
    expect((await handleTotpEnrollFactor({ ...base, sessionId: null, },)).status,).toBe(401,);
    expect((await handleTotpEnrollFactor({ ...base, config: directConfig("",), },)).status,).toBe(503,);
    expect(
      (await handleTotpEnrollFactor({
        ...base,
        limiter: exhaustedLimiter(`mfa-enroll:${userId}`,),
      },)).status,
    ).toBe(429,);

    expect(await db.selectFrom("auth_factors",).selectAll().execute(),).toHaveLength(0,);
  });

  test("confirm maps not-found, wrong-code and consumed, and refuses keyless/rate-limited", async () => {
    const userId = await insertUsers(db, "totp-direct", "Direct",);
    const nowMs = 1_700_000_000_000;
    const now = (): number => nowMs;
    const enrolledRes = await handleTotpEnrollFactor({
      database: db,
      config: directConfig(),
      userId,
      sessionId: "sess-1",
    },);

    expect(enrolledRes.status,).toBe(200,);
    const enrolled = await enrolledRes.json() as { factorId: string; secret: string };
    const codeNow = totp(base32Decode(enrolled.secret,), nowMs,);
    const base = {
      database: db,
      config: directConfig(),
      userId,
      sessionId: "sess-1",
      factorId: enrolled.factorId,
      now,
    };

    expect((await handleTotpConfirmFactor({ ...base, userId: null, code: codeNow, },)).status,).toBe(401,);
    expect((await handleTotpConfirmFactor({ ...base, config: directConfig("",), code: codeNow, },)).status,).toBe(503,);
    expect(
      (await handleTotpConfirmFactor({
        ...base,
        code: codeNow,
        limiter: exhaustedLimiter(`mfa-totp-verify:${userId}`,),
      },)).status,
    ).toBe(429,);

    expect((await handleTotpConfirmFactor({ ...base, factorId: "no-such-factor", code: codeNow, },)).status,).toBe(
      404,
    );

    expect(
      (await handleTotpConfirmFactor({
        ...base,
        code: totp(base32Decode(enrolled.secret,), nowMs + 600_000,),
      },)).status,
    ).toBe(401,);

    const confirmedRes = await handleTotpConfirmFactor({ ...base, code: codeNow, },);
    expect(confirmedRes.status,).toBe(200,);
    const confirmed = await confirmedRes.json() as { verified: boolean; recoveryCodes: string[] };
    expect(confirmed.verified,).toBe(true,);
    expect(confirmed.recoveryCodes,).toHaveLength(10,);

    // A second confirm of an already-active factor is consumed (410).
    const again = await handleTotpConfirmFactor({ ...base, code: codeNow, },);
    expect(again.status,).toBe(410,);
  });

  test("verify refuses anonymous, forbidden, keyless and rate-limited callers; disable needs a valid code", async () => {
    const userId = await insertUsers(db, "totp-direct", "Direct",);
    const nowMs = 1_700_000_000_000;
    const now = (): number => nowMs;
    const enrolled = await (await handleTotpEnrollFactor({
      database: db,
      config: directConfig(),
      userId,
      sessionId: "sess-1",
    },)).json() as { factorId: string; secret: string };

    const confirmed = await (await handleTotpConfirmFactor({
      database: db,
      config: directConfig(),
      userId,
      sessionId: "sess-1",
      factorId: enrolled.factorId,
      code: totp(base32Decode(enrolled.secret,), nowMs,),
      now,
    },)).json() as { recoveryCodes: string[] };

    const recovery = confirmed.recoveryCodes[0] as string;
    const base = {
      database: db,
      config: directConfig(),
      userId,
      sessionId: "sess-1",
      userRole: "user",
      factorId: enrolled.factorId,
      purpose: "login" as const,
      now,
    };

    expect((await handleTotpVerifyFactor({ ...base, userId: null, code: recovery, },)).status,).toBe(401,);
    expect((await handleTotpVerifyFactor({ ...base, sessionId: null, code: recovery, },)).status,).toBe(401,);
    expect((await handleTotpVerifyFactor({ ...base, userRole: null, code: recovery, },)).status,).toBe(403,);
    expect((await handleTotpVerifyFactor({ ...base, config: directConfig("",), code: recovery, },)).status,).toBe(503,);
    expect(
      (await handleTotpVerifyFactor({
        ...base,
        code: recovery,
        limiter: exhaustedLimiter(`mfa-totp-verify:${userId}`,),
      },)).status,
    ).toBe(429,);

    // Recovery code elevates once, then is spent.
    const elevated = await handleTotpVerifyFactor({ ...base, code: recovery, },);
    expect(elevated.status,).toBe(200,);
    const decoded = await verifyJwt({ secret: JWT_SECRET, token: tokenFrom(elevated,), },);
    expect(decoded.valid,).toBe(true,);
    expect((await handleTotpVerifyFactor({ ...base, code: recovery, },)).status,).toBe(401,);

    // Disable with a wrong code leaves the factor; a valid next-step code deletes it.
    expect(
      (await handleTotpVerifyFactor({
        ...base,
        purpose: "disable",
        code: totp(base32Decode(enrolled.secret,), nowMs + 600_000,),
      },)).status,
    ).toBe(401,);

    expect(await db.selectFrom("auth_factors",).selectAll().execute(),).toHaveLength(1,);

    const disabled = await handleTotpVerifyFactor({
      ...base,
      purpose: "disable",
      code: totp(base32Decode(enrolled.secret,), nowMs + 30_000,),
      now: (): number => nowMs + 30_000,
    },);

    expect(disabled.status,).toBe(200,);
    const disabledBody = await disabled.json() as { disabled: boolean };
    expect(disabledBody.disabled,).toBe(true,);
    expect(await db.selectFrom("auth_factors",).selectAll().execute(),).toHaveLength(0,);
  });
});

describe("totpRoute mounting", () => {
  test("mounts enroll/confirm at the default prefix and refuses anonymous identity", async () => {
    const userId = await insertUsers(db, "totp-direct", "Direct",);
    const app = new Elysia()
      .derive(() => ({ userId, sessionId: "sess-1", userRole: "user", }))
      .use(totpRoute({
        database: db,
        config: directConfig(),
        limiters: { enrollLimiter: createEnrollLimiter(), verifyLimiter: createVerifyLimiter(), },
      },),) as unknown as TestApp;

    const enrollRes = await post(app, "/api/auth/factors/totp/enroll", {},);
    expect(enrollRes.status,).toBe(200,);
    const enrolled = await enrollRes.json() as { factorId: string; secret: string };
    const confirmRes = await post(app, "/api/auth/factors/totp/confirm", {
      factorId: enrolled.factorId,
      code: totp(base32Decode(enrolled.secret,), Date.now(),),
    },);

    expect(confirmRes.status,).toBe(200,);

    const anonymous = new Elysia()
      .derive(() => ({ userId: null, sessionId: null, userRole: null, }))
      .use(totpRoute({
        database: db,
        config: directConfig(),
        limiters: { enrollLimiter: createEnrollLimiter(), verifyLimiter: createVerifyLimiter(), },
      },),) as unknown as TestApp;

    expect((await post(anonymous, "/api/auth/factors/totp/enroll", {},)).status,).toBe(401,);
    expect(
      (await post(anonymous, "/api/auth/factors/totp/confirm", {
        factorId: enrolled.factorId,
        code: "123456",
      },)).status,
    ).toBe(401,);

    expect(
      (await post(anonymous, "/api/auth/factors/totp/verify", {
        factorId: enrolled.factorId,
        code: "123456",
        purpose: "login",
      },)).status,
    ).toBe(401,);
  });
});
