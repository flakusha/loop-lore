// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: Account verification codes + self-service password reset
 *
 * Covers the four public account-code endpoints over real HTTP + SQLite:
 * CSRF rejection, fail-closed delivery without a MessageBridge, handler and
 * schema validation, single-use email verification, password reset with
 * session revocation, generic unknown-token errors, and the token limiter.
 *
 * The main server runs without a MessageBridge so the request endpoints stay
 * fail-closed (503). A second server injects a capturing fake bridge to cover
 * the request -> deliver -> consume happy path for verification and reset;
 * plaintext codes are also seeded through the production `issueAccountToken`
 * issuer where delivery is not under test.
 *
 * Sessions are minted directly (see helpers/session.ts): the login endpoint
 * is rate limited per IP process-wide, so a full-suite run would otherwise
 * exhaust the shared budget.
 */

import { verifyPassword, } from "@/auth/password";
import { UserRole, } from "@/db/enums";
import type { AdapterMessage, } from "@/integrations/adapter";
import type { MessageBridge, } from "@/integrations/bridge";
import {
  AccountTokenPurpose,
  hashAccountToken,
  issueAccountToken,
} from "@/routes/auth/account-tokens";
import { accountMailLimiter, accountTokenLimiter, } from "@/routes/auth/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { SEED, seedUsers, } from "../helpers/seed";
import { createTestServer, type TestServer, } from "../helpers/server";
import { createTestSession, type TestSession, } from "../helpers/session";

/** Known email assigned to the seeded user for account-code requests. */
const TEST_EMAIL = "e2euser@example.com";

/** Raw HTTP result with the parsed JSON envelope, when any. */
interface JsonResult {
  status: number;
  headers: Headers;
  body: Record<string, unknown>;
}

/**
 * POST a JSON payload to a route with session-bound CSRF headers when a
 * session is supplied.
 * @param server - the running test server.
 * @param path - absolute route path.
 * @param payload - JSON request body.
 * @param session - optional session to present as cookie + CSRF double-submit.
 * @returns status, headers and parsed JSON body.
 */
async function postJson(
  server: TestServer,
  path: string,
  payload: unknown,
  session?: TestSession,
): Promise<JsonResult> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  if (session) {
    headers["Cookie"] = `ll_token=${session.token}; csrf_token=${session.csrf}`;
    headers["X-CSRF-Token"] = session.csrf;
  }

  const res = await fetch(`${server.url}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload,),
  },);

  const text = await res.text();
  const body = text.length > 0 ? JSON.parse(text,) as Record<string, unknown> : {};
  return { status: res.status, headers: res.headers, body, };
}

describe("Account codes + password reset E2E", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await createTestServer({ auth: { required: true, }, },);
    await seedUsers(server.db,);
    await server.db
      .updateTable("users",)
      .set({ email: TEST_EMAIL, email_verified_at: null, },)
      .where("id", "=", SEED.user.id,)
      .execute();
  },);

  beforeEach(() => {
    accountMailLimiter.clear();
    accountTokenLimiter.clear();
  },);

  afterEach(() => {
    accountMailLimiter.clear();
    accountTokenLimiter.clear();
  },);

  afterAll(async () => {
    if (server) { await server.close(); }
  },);

  /** @returns the number of stored account tokens. */
  async function tokenCount(): Promise<number> {
    const rows = await server.db.selectFrom("account_tokens",).select("id",).execute();
    return rows.length;
  }

  /** @returns the seeded user's mutable account fields. */
  async function userRow() {
    return server.db
      .selectFrom("users",)
      .select(["email_verified_at", "secret_hash",],)
      .where("id", "=", SEED.user.id,)
      .executeTakeFirst();
  }

  /** @returns the number of live sessions for the seeded user. */
  async function sessionCount(): Promise<number> {
    const rows = await server.db
      .selectFrom("sessions",)
      .select("id",)
      .where("user_id", "=", SEED.user.id,)
      .execute();

    return rows.length;
  }

  test("account-code POST without CSRF credentials is rejected with 403", async () => {
    const res = await postJson(server, "/api/v1/auth/password/reset", {
      token: "a".repeat(64,),
      password: "new-password",
    },);

    expect(res.status,).toBe(403,);
    expect(res.headers.get("content-type",),).toContain("application/json",);
    expect(res.body.error,).toBe("csrf_verification_failed",);
    expect(typeof res.body.message,).toBe("string",);
    expect((res.body.message as string).length,).toBeGreaterThan(0,);
  });

  test("code request endpoints fail closed with 503 when no delivery bridge exists", async () => {
    const session = await createTestSession(server.db, SEED.user.id, UserRole.User,);
    const before = await tokenCount();

    const verifyRequest = await postJson(
      server,
      "/api/v1/auth/email/verify/request",
      { email: TEST_EMAIL, },
      session,
    );

    expect(verifyRequest.status,).toBe(503,);
    expect(verifyRequest.body.code,).toBe("SERVICE_UNAVAILABLE",);
    expect(typeof verifyRequest.body.error,).toBe("string",);

    const forgot = await postJson(
      server,
      "/api/v1/auth/password/forgot",
      { email: TEST_EMAIL, },
      session,
    );

    expect(forgot.status,).toBe(503,);
    expect(forgot.body.code,).toBe("SERVICE_UNAVAILABLE",);
    expect(typeof forgot.body.error,).toBe("string",);

    expect(await tokenCount(),).toBe(before,);
  });

  test("handler-level bad input returns 400 without issuing tokens", async () => {
    const session = await createTestSession(server.db, SEED.user.id, UserRole.User,);
    const before = await tokenCount();

    const badEmail = await postJson(
      server,
      "/api/v1/auth/email/verify/request",
      { email: "not-an-email", },
      session,
    );

    expect(badEmail.status,).toBe(400,);
    expect(badEmail.body.code,).toBe("BAD_REQUEST",);

    const missingDestination = await postJson(
      server,
      "/api/v1/auth/password/forgot",
      { email: TEST_EMAIL, channel: "telegram", },
      session,
    );

    expect(missingDestination.status,).toBe(400,);
    expect(missingDestination.body.code,).toBe("BAD_REQUEST",);

    expect(await tokenCount(),).toBe(before,);
  });

  test("email verification consumes a real issued token exactly once", async () => {
    const session = await createTestSession(server.db, SEED.user.id, UserRole.User,);
    const token = await issueAccountToken({
      database: server.db,
      userId: SEED.user.id,
      purpose: AccountTokenPurpose.VerifyEmail,
    },);

    expect(token,).toMatch(/^[a-f0-9]{64}$/,);

    const verified = await postJson(server, "/api/v1/auth/email/verify", { token, }, session,);
    expect(verified.status,).toBe(200,);
    expect(verified.body.ok,).toBe(true,);

    const user = await userRow();
    expect(typeof user?.email_verified_at,).toBe("number",);

    const tokenRow = await server.db
      .selectFrom("account_tokens",)
      .select(["consumed_at",],)
      .where("token_hash", "=", hashAccountToken(token,),)
      .executeTakeFirst();

    expect(tokenRow?.consumed_at,).not.toBeNull();

    const replay = await postJson(server, "/api/v1/auth/email/verify", { token, }, session,);
    expect(replay.status,).toBe(400,);
    expect(replay.body.code,).toBe("BAD_REQUEST",);

    const afterReplay = await server.db
      .selectFrom("account_tokens",)
      .select(["consumed_at",],)
      .where("token_hash", "=", hashAccountToken(token,),)
      .executeTakeFirst();

    expect(afterReplay?.consumed_at,).toBe(tokenRow?.consumed_at,);
  });

  test("password reset rotates the hash, revokes sessions, and is single-use", async () => {
    const session = await createTestSession(server.db, SEED.user.id, UserRole.User,);
    const token = await issueAccountToken({
      database: server.db,
      userId: SEED.user.id,
      purpose: AccountTokenPurpose.ResetPassword,
    },);

    const before = await userRow();
    const oldHash = before?.secret_hash ?? "";
    expect(oldHash.length,).toBeGreaterThan(0,);

    const reset = await postJson(
      server,
      "/api/v1/auth/password/reset",
      { token, password: "new-password-e2e", },
      session,
    );

    expect(reset.status,).toBe(200,);
    expect(reset.body.ok,).toBe(true,);

    const updated = await userRow();
    const newHash = updated?.secret_hash ?? "";
    expect(newHash.length,).toBeGreaterThan(0,);
    expect(newHash,).not.toBe(oldHash,);
    expect(await verifyPassword("new-password-e2e", newHash,),).toBe(true,);

    expect(await sessionCount(),).toBe(0,);

    const tokenRow = await server.db
      .selectFrom("account_tokens",)
      .select(["consumed_at",],)
      .where("token_hash", "=", hashAccountToken(token,),)
      .executeTakeFirst();

    expect(tokenRow?.consumed_at,).not.toBeNull();

    const me = await fetch(`${server.url}/api/v1/auth/me`, {
      headers: { Cookie: `ll_token=${session.token}`, },
    },);

    expect(me.status,).toBe(401,);
    const meBody = await me.json() as { code?: string };
    expect(meBody.code,).toBe("UNAUTHORIZED",);

    const fresh = await createTestSession(server.db, SEED.user.id, UserRole.User,);
    const replay = await postJson(
      server,
      "/api/v1/auth/password/reset",
      { token, password: "another-password", },
      fresh,
    );

    expect(replay.status,).toBe(400,);
    expect(replay.body.code,).toBe("BAD_REQUEST",);

    const afterReplay = await userRow();
    expect(afterReplay?.secret_hash,).toBe(newHash,);
  });

  test("unknown tokens return the same generic 400 without mutating state", async () => {
    const session = await createTestSession(server.db, SEED.user.id, UserRole.User,);
    const userBefore = await userRow();
    const tokensBefore = await tokenCount();
    const sessionsBefore = await sessionCount();

    const verify = await postJson(
      server,
      "/api/v1/auth/email/verify",
      { token: "a".repeat(64,), },
      session,
    );

    expect(verify.status,).toBe(400,);
    expect(verify.body.code,).toBe("BAD_REQUEST",);

    const reset = await postJson(
      server,
      "/api/v1/auth/password/reset",
      { token: "b".repeat(64,), password: "new-password", },
      session,
    );

    expect(reset.status,).toBe(400,);
    expect(reset.body.code,).toBe("BAD_REQUEST",);

    expect(typeof verify.body.error,).toBe("string",);
    expect((verify.body.error as string).length,).toBeGreaterThan(0,);
    expect(reset.body.error,).toBe(verify.body.error,);

    const userAfter = await userRow();
    expect(userAfter,).toEqual(userBefore,);
    expect(await tokenCount(),).toBe(tokensBefore,);
    expect(await sessionCount(),).toBe(sessionsBefore,);
  });

  test("token consumption limiter answers 429 with rate-limit headers", async () => {
    const session = await createTestSession(server.db, SEED.user.id, UserRole.User,);
    const payload = { token: "c".repeat(64,), password: "new-password", };

    for (let i = 0; i < 10; i++) {
      const attempt = await postJson(server, "/api/v1/auth/password/reset", payload, session,);
      expect(attempt.status,).toBe(400,);
      expect(attempt.body.code,).toBe("BAD_REQUEST",);
    }

    const limited = await postJson(server, "/api/v1/auth/password/reset", payload, session,);
    expect(limited.status,).toBe(429,);
    expect(limited.headers.get("content-type",),).toContain("application/json",);
    expect(limited.body.code,).toBe("TOO_MANY_REQUESTS",);
    expect(limited.headers.get("X-RateLimit-Limit",),).toBe("10",);
    expect(limited.headers.get("X-RateLimit-Remaining",),).toBe("0",);

    const retryAfter = Number(limited.headers.get("Retry-After",),);
    expect(Number.isInteger(retryAfter,) && retryAfter > 0,).toBe(true,);
  });

  test("schema violations return the 422 validation envelope", async () => {
    const session = await createTestSession(server.db, SEED.user.id, UserRole.User,);
    const tokensBefore = await tokenCount();
    const userBefore = await userRow();

    const cases: Array<{ path: string; payload: unknown }> = [
      {
        path: "/api/v1/auth/email/verify/request",
        payload: { email: TEST_EMAIL, channel: "carrier-pigeon", },
      },
      { path: "/api/v1/auth/email/verify", payload: { token: "abc", }, },
      {
        path: "/api/v1/auth/password/reset",
        payload: { token: "a".repeat(64,), password: "12345", },
      },
      { path: "/api/v1/auth/email/verify/request", payload: {}, },
    ];

    for (const item of cases) {
      const res = await postJson(server, item.path, item.payload, session,);
      expect(res.status,).toBe(422,);
      expect(res.body.code,).toBe("VALIDATION_ERROR",);
      expect(Array.isArray(res.body.details,),).toBe(true,);
      expect((res.body.details as unknown[]).length,).toBeGreaterThan(0,);
    }

    expect(await tokenCount(),).toBe(tokensBefore,);
    expect(await userRow(),).toEqual(userBefore,);
  });
});

describe("Account codes + password reset E2E (injected MessageBridge)", () => {
  let server: TestServer;
  const sent: AdapterMessage[] = [];

  const fakeBridge: MessageBridge = {
    send(_target, message,) {
      sent.push(message,);
      return Promise.resolve({
        ok: true,
        adapter: "capture",
        id: message.id,
        idempotencyKey: `test-${message.id}`,
      },);
    },
    onMessage() {},
    receive() {
      return true;
    },
  };

  beforeAll(async () => {
    server = await createTestServer({ auth: { required: true, }, }, false, fakeBridge,);
    await seedUsers(server.db,);
    await server.db
      .updateTable("users",)
      .set({ email: TEST_EMAIL, email_verified_at: null, },)
      .where("id", "=", SEED.user.id,)
      .execute();
  },);

  beforeEach(() => {
    accountMailLimiter.clear();
    accountTokenLimiter.clear();
    sent.length = 0;
  },);

  afterEach(() => {
    accountMailLimiter.clear();
    accountTokenLimiter.clear();
  },);

  afterAll(async () => {
    if (server) { await server.close(); }
  },);

  test("verification request delivers a 64-hex code that verifies the email once", async () => {
    const session = await createTestSession(server.db, SEED.user.id, UserRole.User,);
    const before = (await server.db.selectFrom("account_tokens",).select("id",).execute()).length;

    const requested = await postJson(
      server,
      "/api/v1/auth/email/verify/request",
      { email: TEST_EMAIL, },
      session,
    );

    expect(requested.status,).toBe(200,);
    expect(requested.body.ok,).toBe(true,);
    expect(sent.length,).toBe(1,);

    const message = sent[0];
    expect(message?.target,).toBe(TEST_EMAIL,);
    const code = message?.body.match(/[a-f0-9]{64}/,)?.[0] ?? "";
    expect(code,).toMatch(/^[a-f0-9]{64}$/,);

    const tokenRow = await server.db
      .selectFrom("account_tokens",)
      .select(["consumed_at", "purpose",],)
      .where("token_hash", "=", hashAccountToken(code,),)
      .executeTakeFirst();

    expect(tokenRow?.purpose,).toBe(AccountTokenPurpose.VerifyEmail,);
    expect(tokenRow?.consumed_at,).toBeNull();

    const afterRequest = (await server.db.selectFrom("account_tokens",).select("id",).execute()).length;
    expect(afterRequest,).toBe(before + 1,);

    const verified = await postJson(server, "/api/v1/auth/email/verify", { token: code, }, session,);
    expect(verified.status,).toBe(200,);
    expect(verified.body.ok,).toBe(true,);

    const user = await server.db
      .selectFrom("users",)
      .select(["email_verified_at",],)
      .where("id", "=", SEED.user.id,)
      .executeTakeFirst();

    expect(typeof user?.email_verified_at,).toBe("number",);

    const consumedRow = await server.db
      .selectFrom("account_tokens",)
      .select(["consumed_at",],)
      .where("token_hash", "=", hashAccountToken(code,),)
      .executeTakeFirst();

    expect(consumedRow?.consumed_at,).not.toBeNull();

    const replay = await postJson(server, "/api/v1/auth/email/verify", { token: code, }, session,);
    expect(replay.status,).toBe(400,);
    expect(replay.body.code,).toBe("BAD_REQUEST",);
  });

  test("password forgot delivers a 64-hex code that resets the password once", async () => {
    const session = await createTestSession(server.db, SEED.user.id, UserRole.User,);
    const before = await server.db
      .selectFrom("users",)
      .select(["secret_hash",],)
      .where("id", "=", SEED.user.id,)
      .executeTakeFirst();

    const oldHash = before?.secret_hash ?? "";
    expect(oldHash.length,).toBeGreaterThan(0,);

    const requested = await postJson(
      server,
      "/api/v1/auth/password/forgot",
      { email: TEST_EMAIL, },
      session,
    );

    expect(requested.status,).toBe(200,);
    expect(requested.body.ok,).toBe(true,);
    expect(sent.length,).toBe(1,);

    const message = sent[0];
    expect(message?.target,).toBe(TEST_EMAIL,);
    const code = message?.body.match(/[a-f0-9]{64}/,)?.[0] ?? "";
    expect(code,).toMatch(/^[a-f0-9]{64}$/,);

    const tokenRow = await server.db
      .selectFrom("account_tokens",)
      .select(["consumed_at", "purpose",],)
      .where("token_hash", "=", hashAccountToken(code,),)
      .executeTakeFirst();

    expect(tokenRow?.purpose,).toBe(AccountTokenPurpose.ResetPassword,);
    expect(tokenRow?.consumed_at,).toBeNull();

    const reset = await postJson(
      server,
      "/api/v1/auth/password/reset",
      { token: code, password: "new-password-e2e", },
      session,
    );

    expect(reset.status,).toBe(200,);
    expect(reset.body.ok,).toBe(true,);

    const updated = await server.db
      .selectFrom("users",)
      .select(["secret_hash",],)
      .where("id", "=", SEED.user.id,)
      .executeTakeFirst();

    const newHash = updated?.secret_hash ?? "";
    expect(newHash,).not.toBe(oldHash,);
    expect(await verifyPassword("new-password-e2e", newHash,),).toBe(true,);

    const sessions = await server.db
      .selectFrom("sessions",)
      .select("id",)
      .where("user_id", "=", SEED.user.id,)
      .execute();

    expect(sessions.length,).toBe(0,);

    const consumedRow = await server.db
      .selectFrom("account_tokens",)
      .select(["consumed_at",],)
      .where("token_hash", "=", hashAccountToken(code,),)
      .executeTakeFirst();

    expect(consumedRow?.consumed_at,).not.toBeNull();

    const fresh = await createTestSession(server.db, SEED.user.id, UserRole.User,);
    const replay = await postJson(
      server,
      "/api/v1/auth/password/reset",
      { token: code, password: "another-password", },
      fresh,
    );

    expect(replay.status,).toBe(400,);
    expect(replay.body.code,).toBe("BAD_REQUEST",);
  });
});
