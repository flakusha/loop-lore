// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Focused tests for account email verification and password reset. Uses the
 * full migration chain (createTestDb), isolated rate limiters and a capturing
 * message bridge; no network, no shared limiter state.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { hashPassword, verifyPassword, } from "../../auth/password";
import type { Config, } from "../../config/schema";
import type { MessageBridge, } from "../../integrations/bridge";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  handleAccountCodeRequest,
  handleEmailChangeConfirm,
  handleEmailChangeRequest,
  handlePasswordReset,
  handleVerifyEmail,
  normalizeAccountEmail,
} from "./account-email";
import { ACCOUNT_TOKEN_TTL_MS, AccountTokenPurpose, } from "./account-tokens";
import {
  authPublicRoutes,
  createAccountMailLimiter,
  createAccountTokenLimiter,
  createRegisterLimiter,
} from "./index";

const USER_ID = "acct-user-1";
const EMAIL = "alice@example.com";
const PASSWORD = "old-password";

interface CapturedMail {
  to: string;
  body: string;
}

/** @returns A bridge that records every message and always succeeds. */
function makeBridge(): { bridge: MessageBridge; messages: CapturedMail[] } {
  const messages: CapturedMail[] = [];
  const bridge = {
    send: async (to: string, message: { body: string; id: string },) => {
      messages.push({ to, body: message.body, },);
      return { ok: true, adapter: "email", id: message.id, idempotencyKey: message.id, };
    },
  } as unknown as MessageBridge;

  return { bridge, messages, };
}

/** @param url Request URL. @returns A JSON-negotiated POST request. */
function postJson(url: string,): Request {
  return new Request(url, {
    method: "POST",
    headers: { "Accept": "application/json", "Content-Type": "application/json", },
    body: "{}",
  },);
}

/** @param body - mail body. @returns The token embedded in it. */
function tokenFrom(body: string,): string {
  return body.match(/\b[a-f0-9]{64}\b/,)?.[0] ?? "";
}

/** @param response - handler result. @returns Parsed JSON body. */
async function json(response: Response,): Promise<Record<string, unknown>> {
  return await response.json() as Record<string, unknown>;
}

describe("account email verification + password reset", () => {
  let fixture: TestDb;
  let mailLimiter: RateLimiter;
  let tokenLimiter: RateLimiter;
  let clock: number;

  beforeEach(async () => {
    fixture = await createTestDb();
    mailLimiter = createAccountMailLimiter();
    tokenLimiter = createAccountTokenLimiter();
    clock = 1_800_000_000_000;
    await fixture.db.insertInto("users",).values({
      id: USER_ID,
      username: "alice",
      display_name: "Alice",
      secret_hash: await hashPassword(PASSWORD,),
      email: EMAIL,
      role: "user",
      status: "active",
      settings: "{}",
    },).execute();
  },);

  afterEach(() => {
    mailLimiter.destroy();
    tokenLimiter.destroy();
    fixture.sqlite.close();
  },);

  test("request answers identically for known and unknown addresses", async () => {
    const { bridge, messages, } = makeBridge();
    const options = {
      request: postJson("http://localhost/api/auth/password/forgot",),
      database: fixture.db,
      bridge,
      ip: "203.0.113.7",
      limiter: mailLimiter,
      purpose: AccountTokenPurpose.ResetPassword,
      now: () => clock,
    };

    const known = await handleAccountCodeRequest({ ...options, email: EMAIL, },);
    const unknown = await handleAccountCodeRequest({ ...options, email: "nobody@example.com", },);

    expect(known.status,).toBe(200,);
    expect(unknown.status,).toBe(200,);
    const knownBody = await json(known,);
    const unknownBody = await json(unknown,);
    expect(knownBody,).toEqual(unknownBody,);
    expect(knownBody.ok,).toBe(true,);
    expect(messages,).toHaveLength(1,);
    expect(messages[0]?.to,).toBe(EMAIL,);
  });

  test("verification code is single use and expires", async () => {
    const { bridge, messages, } = makeBridge();
    const request = postJson("http://localhost/api/auth/email/verify/request",);
    await handleAccountCodeRequest({
      request,
      database: fixture.db,
      bridge,
      email: EMAIL,
      ip: "203.0.113.8",
      limiter: mailLimiter,
      purpose: AccountTokenPurpose.VerifyEmail,
      now: () => clock,
    },);

    const token = tokenFrom(messages[0]?.body ?? "",);
    expect(token,).toHaveLength(64,);

    const stored = await fixture.db
      .selectFrom("account_tokens",)
      .select("token_hash",)
      .executeTakeFirst();

    expect(stored?.token_hash,).not.toBe(token,);

    const verify = (value: string,) =>
      handleVerifyEmail({
        request: postJson("http://localhost/api/auth/email/verify",),
        database: fixture.db,
        token: value,
        ip: "203.0.113.9",
        limiter: tokenLimiter,
        now: () => clock,
      },);

    expect((await verify(token,)).status,).toBe(200,);
    const user = await fixture.db
      .selectFrom("users",)
      .select("email_verified_at",)
      .where("id", "=", USER_ID,)
      .executeTakeFirst();

    expect(user?.email_verified_at,).not.toBeNull();

    expect((await verify(token,)).status,).toBe(400,);

    await handleAccountCodeRequest({
      request,
      database: fixture.db,
      bridge,
      email: EMAIL,
      ip: "203.0.113.8",
      limiter: mailLimiter,
      purpose: AccountTokenPurpose.VerifyEmail,
      now: () => clock,
    },);

    clock += ACCOUNT_TOKEN_TTL_MS + 1;
    expect((await verify(tokenFrom(messages[1]?.body ?? "",),)).status,).toBe(400,);
  });

  test("reset rotates password and revokes sessions", async () => {
    const { bridge, messages, } = makeBridge();
    await fixture.db.insertInto("sessions",).values({
      id: "session-1",
      user_id: USER_ID,
      secret_hash: "session-secret",
      expires_at: new Date(clock + 86_400_000,).toISOString(),
    },).execute();

    await handleAccountCodeRequest({
      request: postJson("http://localhost/api/auth/password/forgot",),
      database: fixture.db,
      bridge,
      email: EMAIL,
      ip: "203.0.113.10",
      limiter: mailLimiter,
      purpose: AccountTokenPurpose.ResetPassword,
      now: () => clock,
    },);

    const token = tokenFrom(messages[0]?.body ?? "",);

    const reset = () =>
      handlePasswordReset({
        request: postJson("http://localhost/api/auth/password/reset",),
        database: fixture.db,
        token,
        password: "new-password",
        ip: "203.0.113.11",
        limiter: tokenLimiter,
        now: () => clock,
      },);

    expect((await reset()).status,).toBe(200,);
    const user = await fixture.db
      .selectFrom("users",)
      .select("secret_hash",)
      .where("id", "=", USER_ID,)
      .executeTakeFirst();

    expect(await verifyPassword("new-password", user?.secret_hash ?? "",),).toBe(true,);
    expect(await verifyPassword(PASSWORD, user?.secret_hash ?? "",),).toBe(false,);
    expect(await fixture.db.selectFrom("sessions",).select("id",).execute(),).toHaveLength(0,);
    expect((await reset()).status,).toBe(400,);
  });

  test("unconfigured delivery fails closed for every address", async () => {
    const options = {
      request: postJson("http://localhost/api/auth/password/forgot",),
      database: fixture.db,
      bridge: undefined,
      ip: "203.0.113.12",
      limiter: mailLimiter,
      purpose: AccountTokenPurpose.ResetPassword,
      now: () => clock,
    };

    const known = await handleAccountCodeRequest({ ...options, email: EMAIL, },);
    const unknown = await handleAccountCodeRequest({ ...options, email: "nobody@example.com", },);
    expect(known.status,).toBe(503,);
    expect(await json(known,),).toEqual(await json(unknown,),);
  });

  test("repeated requests are rate limited", async () => {
    const { bridge, } = makeBridge();
    const options = {
      request: postJson("http://localhost/api/auth/password/forgot",),
      database: fixture.db,
      bridge,
      email: "nobody@example.com",
      ip: "203.0.113.13",
      limiter: mailLimiter,
      purpose: AccountTokenPurpose.ResetPassword,
      now: () => clock,
    };

    for (let i = 0; i < 5; i += 1) {
      expect((await handleAccountCodeRequest(options,)).status,).toBe(200,);
    }

    expect((await handleAccountCodeRequest(options,)).status,).toBe(429,);
  });

  test("email change request and confirm swap to a verified address once", async () => {
    const { bridge, messages, } = makeBridge();
    const requested = await handleEmailChangeRequest({
      database: fixture.db,
      bridge,
      userId: USER_ID,
      newEmail: "  NEW@Example.com ",
      limiter: tokenLimiter,
      now: () => clock,
    },);

    expect(requested.status,).toBe(200,);
    expect(messages[0]?.to,).toBe("new@example.com",);
    const token = tokenFrom(messages[0]?.body ?? "",);
    expect(token,).toHaveLength(64,);

    const invalid = await handleEmailChangeRequest({
      database: fixture.db,
      bridge,
      userId: USER_ID,
      newEmail: "not-an-email",
      limiter: tokenLimiter,
      now: () => clock,
    },);

    expect(invalid.status,).toBe(400,);

    const confirmed = await handleEmailChangeConfirm({
      database: fixture.db,
      userId: USER_ID,
      token,
      limiter: tokenLimiter,
      now: () => clock,
    },);

    expect(confirmed.status,).toBe(200,);
    const user = await fixture.db
      .selectFrom("users",)
      .select(["email", "email_verified_at",],)
      .where("id", "=", USER_ID,)
      .executeTakeFirst();

    expect(user?.email,).toBe("new@example.com",);
    expect(user?.email_verified_at,).toBe(clock,);

    const replay = await handleEmailChangeConfirm({
      database: fixture.db,
      userId: USER_ID,
      token,
      limiter: tokenLimiter,
      now: () => clock,
    },);

    expect(replay.status,).toBe(400,);
  });
});

describe("registration email capture", () => {
  test("stores a normalized address and sends a verification code", async () => {
    const fixture = await createTestDb();
    const registerLimiter = createRegisterLimiter();
    const { bridge, messages, } = makeBridge();
    const config = {
      auth: {
        required: true,
        registrationOpen: true,
        sessionTimeoutHours: 24,
        maxSessionsPerUser: 10,
        demoUsername: "demo",
        demoAutoSetup: false,
        jwtSecret: "test-secret-key-for-jwt-signing",
        jwtExpiresIn: 86_400,
      },
      encryption: { enabled: false, },
    } as unknown as Config;

    try {
      const app = authPublicRoutes({
        database: fixture.db,
        config,
        bridge,
        limiters: { registerLimiter, },
      },);

      const response = await app.handle(
        new Request("http://localhost/api/auth/register", {
          method: "POST",
          headers: {
            "Accept": "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: "username=bobby&password=secret123&email=Bobby%40Example.com",
        },),
      );

      expect(response.status,).toBe(200,);

      const user = await fixture.db
        .selectFrom("users",)
        .select("email",)
        .where("username", "=", "bobby",)
        .executeTakeFirst();

      expect(user?.email,).toBe("bobby@example.com",);
      expect(messages,).toHaveLength(1,);
      expect(tokenFrom(messages[0]?.body ?? "",),).toHaveLength(64,);
    } finally {
      registerLimiter.destroy();
      fixture.sqlite.close();
    }
  });
});

describe("account email normalization", () => {
  test("rejects malformed addresses", () => {
    expect(normalizeAccountEmail("  ALICE@Example.com ",),).toBe("alice@example.com",);
    expect(normalizeAccountEmail("not-an-email",),).toBeNull();
  });
});
