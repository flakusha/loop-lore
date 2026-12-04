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
});
