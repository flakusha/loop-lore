// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct coverage for the account-code route split: translator extraction
 * and mounting the four unauthenticated endpoints. Hermetic SQLite, stub
 * bridge, isolated limiter; unknown addresses answer 200 without delivery.
 */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Config, } from "../../config/schema";
import type { MessageBridge, } from "../../integrations/bridge";
import { createTestDb, } from "../../test-utils/create-test-db";
import { accountCodeRoutes, translatorFrom, } from "./account-code-routes";
import { AccountTokenPurpose, } from "./account-tokens";
import { createAccountMailLimiter, createAccountTokenLimiter, } from "./shared";

describe("account-code routes", () => {
  /** @returns A bridge that records every message and always succeeds. */
  function createBridge(): { bridge: MessageBridge; messages: { to: string; body: string }[] } {
    const messages: { to: string; body: string }[] = [];
    const bridge = {
      send: async (to: string, message: { body: string; id: string },) => {
        messages.push({ to, body: message.body, },);
        return { ok: true, adapter: "email", id: message.id, idempotencyKey: message.id, };
      },
    } as unknown as MessageBridge;

    return { bridge, messages, };
  }

  /** Mount the four account-code endpoints with isolated limiters. */
  function mountApp(
    database: Awaited<ReturnType<typeof createTestDb>>["db"],
    bridge: MessageBridge,
    mailLimiter: import("../../middleware/rate-limit").RateLimiter,
    tokenLimiter: import("../../middleware/rate-limit").RateLimiter,
  ): Elysia {
    return new Elysia().use(
      accountCodeRoutes(
        {
          database,
          config: {} as unknown as Config,
          bridge,
          limiters: { accountMailLimiter: mailLimiter, accountTokenLimiter: tokenLimiter, },
        },
        "/api",
      ),
    );
  }

  test("translatorFrom extracts the host translator when present", () => {
    const t = ((key: string,): string => key) as unknown as (
      import("../../i18n/types").TranslatorFn
    );

    expect(translatorFrom({ t, },),).toBe(t,);
    expect(translatorFrom({},),).toBeUndefined();
  });

  test("accountCodeRoutes answers unknown addresses without enumeration", async () => {
    const fixture = await createTestDb();
    const mailLimiter = createAccountMailLimiter();
    const tokenLimiter = createAccountTokenLimiter();
    const config = {} as unknown as Config;
    const bridge = {
      send: async () => ({ ok: true, adapter: "email", id: "m", idempotencyKey: "m", }),
    } as unknown as MessageBridge;

    try {
      const app = new Elysia().use(
        accountCodeRoutes(
          {
            database: fixture.db,
            config,
            bridge,
            limiters: { accountMailLimiter: mailLimiter, accountTokenLimiter: tokenLimiter, },
          },
          "/api",
        ),
      );

      const response = await app.handle(
        new Request("http://localhost/api/auth/email/verify/request", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: JSON.stringify({ email: "nobody@example.com", },),
        },),
      );

      expect(response.status,).toBe(200,);
      expect(AccountTokenPurpose.VerifyEmail,).toBe("verify_email",);
    } finally {
      mailLimiter.destroy();
      tokenLimiter.destroy();
      fixture.sqlite.close();
    }
  });

  test("verify rejects an unknown token through the route", async () => {
    const fixture = await createTestDb();
    const mailLimiter = createAccountMailLimiter();
    const tokenLimiter = createAccountTokenLimiter();

    try {
      const app = mountApp(fixture.db, createBridge().bridge, mailLimiter, tokenLimiter,);
      const response = await app.handle(
        new Request("http://localhost/api/auth/email/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: JSON.stringify({ token: "a".repeat(64,), },),
        },),
      );

      expect(response.status,).toBe(400,);
    } finally {
      mailLimiter.destroy();
      tokenLimiter.destroy();
      fixture.sqlite.close();
    }
  });

  test("forgot answers 200 for unknown addresses through the route", async () => {
    const fixture = await createTestDb();
    const mailLimiter = createAccountMailLimiter();
    const tokenLimiter = createAccountTokenLimiter();

    try {
      const app = mountApp(fixture.db, createBridge().bridge, mailLimiter, tokenLimiter,);
      const response = await app.handle(
        new Request("http://localhost/api/auth/password/forgot", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: JSON.stringify({ email: "nobody@example.com", },),
        },),
      );

      expect(response.status,).toBe(200,);
    } finally {
      mailLimiter.destroy();
      tokenLimiter.destroy();
      fixture.sqlite.close();
    }
  });

  test("reset rejects an unknown token through the route", async () => {
    const fixture = await createTestDb();
    const mailLimiter = createAccountMailLimiter();
    const tokenLimiter = createAccountTokenLimiter();

    try {
      const app = mountApp(fixture.db, createBridge().bridge, mailLimiter, tokenLimiter,);
      const response = await app.handle(
        new Request("http://localhost/api/auth/password/reset", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: JSON.stringify({ token: "b".repeat(64,), password: "new-password", },),
        },),
      );

      expect(response.status,).toBe(400,);
    } finally {
      mailLimiter.destroy();
      tokenLimiter.destroy();
      fixture.sqlite.close();
    }
  });

  test("request then verify round-trips through the route", async () => {
    const fixture = await createTestDb();
    const mailLimiter = createAccountMailLimiter();
    const tokenLimiter = createAccountTokenLimiter();
    const { bridge, messages, } = createBridge();

    try {
      await fixture.db.insertInto("users",).values({
        id: "route-user-1",
        username: "routeuser",
        display_name: "Route User",
        secret_hash: "seed",
        email: "route@example.com",
        role: "user",
        status: "active",
        settings: "{}",
      },).execute();

      const app = mountApp(fixture.db, bridge, mailLimiter, tokenLimiter,);
      const requested = await app.handle(
        new Request("http://localhost/api/auth/email/verify/request", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: JSON.stringify({ email: "route@example.com", },),
        },),
      );

      expect(requested.status,).toBe(200,);
      const token = messages[0]?.body.match(/\b[a-f0-9]{64}\b/,)?.[0] ?? "";
      expect(token,).toHaveLength(64,);

      const verified = await app.handle(
        new Request("http://localhost/api/auth/email/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: JSON.stringify({ token, },),
        },),
      );

      expect(verified.status,).toBe(200,);
      const user = await fixture.db
        .selectFrom("users",)
        .select("email_verified_at",)
        .where("id", "=", "route-user-1",)
        .executeTakeFirst();

      expect(user?.email_verified_at,).not.toBeNull();
    } finally {
      mailLimiter.destroy();
      tokenLimiter.destroy();
      fixture.sqlite.close();
    }
  });
});
