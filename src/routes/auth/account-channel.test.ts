// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Multi-channel account-code tests: the channel column defaults to email,
 * issuance is scoped per (user, purpose, channel), consumption is
 * channel-agnostic, and non-email delivery fails closed without sending.
 * Hermetic in-memory DB, stub bridge, isolated limiters.
 */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Config, } from "../../config/schema";
import { FactorKind, } from "../../db/enums";
import type { MessageBridge, } from "../../integrations/bridge";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertAuthFactors, } from "../../test-utils/insert-helpers";
import { accountCodeRoutes, } from "./account-code-routes";
import { deliverAccountCode, } from "./account-delivery";
import { handleAccountCodeRequest, handleVerifyEmail, } from "./account-email";
import {
  AccountChannel,
  AccountTokenPurpose,
  findAccountToken,
  hashAccountToken,
  issueAccountToken,
  normalizeAccountChannel,
} from "./account-tokens";
import { createAccountMailLimiter, createAccountTokenLimiter, } from "./shared";

/** @returns A bridge that records recipients and always succeeds. */
function stubBridge(sent: string[],): MessageBridge {
  return {
    send: async (to: string,) => {
      sent.push(to,);
      return { ok: true, adapter: "email", id: "m", idempotencyKey: "m", };
    },
  } as unknown as MessageBridge;
}

async function seedUser(
  db: Awaited<ReturnType<typeof createTestDb>>["db"],
  id: string,
  email: string,
): Promise<void> {
  await db.insertInto("users",).values({
    id,
    username: id,
    display_name: id,
    secret_hash: "seed",
    email,
    role: "user",
    status: "active",
    settings: "{}",
  },).execute();
}

async function seedFactor(
  db: Awaited<ReturnType<typeof createTestDb>>["db"],
  userId: string,
  kind: FactorKind,
  target: string,
  verifiedAt: number | null = 1_700_000_000_000,
): Promise<void> {
  await insertAuthFactors(db, userId, kind, 1_700_000_000_000, { target, verified_at: verifiedAt, },);
}

describe("account token channels", () => {
  test("normalizeAccountChannel accepts the four channels and rejects the rest", () => {
    expect(normalizeAccountChannel("email",),).toBe("email",);
    expect(normalizeAccountChannel("matrix",),).toBe("matrix",);
    expect(normalizeAccountChannel("telegram",),).toBe("telegram",);
    expect(normalizeAccountChannel("other",),).toBe("other",);
    expect(normalizeAccountChannel("pigeon",),).toBeNull();
    expect(normalizeAccountChannel(undefined,),).toBeNull();
  });

  test("omitted channel stores the email default", async () => {
    const fixture = await createTestDb();
    try {
      await seedUser(fixture.db, "chan-user-1", "chan@example.com",);
      const token = await issueAccountToken({
        database: fixture.db,
        userId: "chan-user-1",
        purpose: AccountTokenPurpose.VerifyEmail,
      },);

      const row = await fixture.db
        .selectFrom("account_tokens",)
        .select("channel",)
        .where("token_hash", "=", hashAccountToken(token,),)
        .executeTakeFirstOrThrow();

      expect(row.channel,).toBe("email",);
    } finally {
      fixture.sqlite.close();
    }
  });

  test("supersede is scoped per channel; lookup is channel-agnostic unless pinned", async () => {
    const fixture = await createTestDb();
    try {
      await seedUser(fixture.db, "chan-user-2", "chan2@example.com",);
      const db = fixture.db;
      const emailOne = await issueAccountToken({
        database: db,
        userId: "chan-user-2",
        purpose: AccountTokenPurpose.VerifyEmail,
        channel: AccountChannel.Email,
      },);

      const matrixOne = await issueAccountToken({
        database: db,
        userId: "chan-user-2",
        purpose: AccountTokenPurpose.VerifyEmail,
        channel: AccountChannel.Matrix,
      },);

      // A second email code burns only the first email code, not the matrix one.
      await issueAccountToken({
        database: db,
        userId: "chan-user-2",
        purpose: AccountTokenPurpose.VerifyEmail,
        channel: AccountChannel.Email,
      },);

      expect(
        await findAccountToken({
          database: db,
          token: emailOne,
          purpose: AccountTokenPurpose.VerifyEmail,
        },),
      ).toBeNull();

      // Channel-agnostic lookup finds the matrix code; an email pin does not.
      expect(
        await findAccountToken({
          database: db,
          token: matrixOne,
          purpose: AccountTokenPurpose.VerifyEmail,
        },),
      ).not.toBeNull();

      expect(
        await findAccountToken({
          database: db,
          token: matrixOne,
          purpose: AccountTokenPurpose.VerifyEmail,
          channel: AccountChannel.Email,
        },),
      ).toBeNull();

      expect(
        await findAccountToken({
          database: db,
          token: matrixOne,
          purpose: AccountTokenPurpose.VerifyEmail,
          channel: AccountChannel.Matrix,
        },),
      ).not.toBeNull();
    } finally {
      fixture.sqlite.close();
    }
  });

  test("a matrix-issued code verifies with no email and no channel", async () => {
    const fixture = await createTestDb();
    const tokenLimiter = createAccountTokenLimiter();
    try {
      await seedUser(fixture.db, "chan-user-3", "chan3@example.com",);
      const token = await issueAccountToken({
        database: fixture.db,
        userId: "chan-user-3",
        purpose: AccountTokenPurpose.VerifyEmail,
        channel: AccountChannel.Matrix,
      },);

      const verified = await handleVerifyEmail({
        request: new Request("http://localhost/api/auth/email/verify",),
        database: fixture.db,
        token,
        ip: "127.0.0.1",
        limiter: tokenLimiter,
      },);

      expect(verified.status,).toBe(200,);
      const user = await fixture.db
        .selectFrom("users",)
        .select("email_verified_at",)
        .where("id", "=", "chan-user-3",)
        .executeTakeFirstOrThrow();

      expect(user.email_verified_at,).not.toBeNull();
    } finally {
      tokenLimiter.destroy();
      fixture.sqlite.close();
    }
  });

  test("email delivery sends; matrix/telegram/other fail closed without sending", async () => {
    const fixture = await createTestDb();
    try {
      const sent: string[] = [];
      const bridge = stubBridge(sent,);
      const delivered = await deliverAccountCode({
        database: fixture.db,
        bridge,
        channel: AccountChannel.Email,
        to: "chan@example.com",
        subject: "s",
        body: "b",
      },);

      expect(delivered.ok,).toBe(true,);

      for (const channel of [AccountChannel.Matrix, AccountChannel.Telegram, AccountChannel.Other,]) {
        const failed = await deliverAccountCode({
          database: fixture.db,
          bridge,
          channel,
          to: "@user:host",
          subject: "s",
          body: "b",
        },);

        expect(failed.ok,).toBe(false,);
      }

      // Only the email send reached the bridge — no fake sends.
      expect(sent,).toEqual(["chan@example.com",],);
    } finally {
      fixture.sqlite.close();
    }
  });

  test("matrix issuance over the handler records the channel and fails closed", async () => {
    const fixture = await createTestDb();
    const mailLimiter = createAccountMailLimiter();
    try {
      await seedUser(fixture.db, "chan-user-4", "chan4@example.com",);
      await seedFactor(fixture.db, "chan-user-4", FactorKind.MessengerMatrix, "@chan:example.org",);
      const issued = await handleAccountCodeRequest({
        request: new Request("http://localhost/api/auth/email/verify/request",),
        database: fixture.db,
        bridge: stubBridge([],),
        email: "chan4@example.com",
        channel: AccountChannel.Matrix,
        destination: "@chan:example.org",
        ip: "127.0.0.1",
        limiter: mailLimiter,
        purpose: AccountTokenPurpose.VerifyEmail,
      },);

      // No matrix provider yet: 503, but the code is issued for the channel.
      expect(issued.status,).toBe(503,);
      const stored = await fixture.db
        .selectFrom("account_tokens",)
        .select("channel",)
        .where("user_id", "=", "chan-user-4",)
        .executeTakeFirstOrThrow();

      expect(stored.channel,).toBe("matrix",);
    } finally {
      mailLimiter.destroy();
      fixture.sqlite.close();
    }
  });

  test("the verify/request route accepts a channel and destination", async () => {
    const fixture = await createTestDb();
    const mailLimiter = createAccountMailLimiter();
    const tokenLimiter = createAccountTokenLimiter();
    try {
      await seedUser(fixture.db, "chan-user-5", "chan5@example.com",);
      await seedFactor(fixture.db, "chan-user-5", FactorKind.MessengerMatrix, "@chan:example.org",);
      const app = new Elysia().use(
        accountCodeRoutes(
          {
            database: fixture.db,
            config: {} as unknown as Config,
            bridge: stubBridge([],),
            limiters: { accountMailLimiter: mailLimiter, accountTokenLimiter: tokenLimiter, },
          },
          "/api",
        ),
      );

      const response = await app.handle(
        new Request("http://localhost/api/auth/email/verify/request", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: JSON.stringify({
            email: "chan5@example.com",
            channel: "matrix",
            destination: "@chan:example.org",
          },),
        },),
      );

      // No matrix provider: 503, but the channel is recorded on the token row.
      expect(response.status,).toBe(503,);
      const stored = await fixture.db
        .selectFrom("account_tokens",)
        .select("channel",)
        .where("user_id", "=", "chan-user-5",)
        .executeTakeFirstOrThrow();

      expect(stored.channel,).toBe("matrix",);
    } finally {
      mailLimiter.destroy();
      tokenLimiter.destroy();
      fixture.sqlite.close();
    }
  });

  test("non-email issuance without a destination is a 400; unknown addresses still answer 200", async () => {
    const fixture = await createTestDb();
    const mailLimiter = createAccountMailLimiter();
    try {
      const missing = await handleAccountCodeRequest({
        request: new Request("http://localhost/api/auth/email/verify/request",),
        database: fixture.db,
        bridge: stubBridge([],),
        email: "chan@example.com",
        channel: AccountChannel.Other,
        ip: "127.0.0.1",
        limiter: mailLimiter,
        purpose: AccountTokenPurpose.VerifyEmail,
      },);

      expect(missing.status,).toBe(400,);

      const unknown = await handleAccountCodeRequest({
        request: new Request("http://localhost/api/auth/password/forgot",),
        database: fixture.db,
        bridge: stubBridge([],),
        email: "nobody@example.com",
        channel: AccountChannel.Telegram,
        destination: "@nobody:example.org",
        ip: "127.0.0.2",
        limiter: mailLimiter,
        purpose: AccountTokenPurpose.ResetPassword,
      },);

      expect(unknown.status,).toBe(200,);
    } finally {
      mailLimiter.destroy();
      fixture.sqlite.close();
    }
  });

  test("attacker-chosen non-email destination never binds a reset/verify code", async () => {
    const fixture = await createTestDb();
    const mailLimiter = createAccountMailLimiter();
    try {
      const cases: { channel: AccountChannel; kind: FactorKind | null; victim: string; attacker: string }[] = [
        {
          channel: AccountChannel.Matrix,
          kind: FactorKind.MessengerMatrix,
          victim: "@victim:example.org",
          attacker: "@attacker:example.org",
        },
        { channel: AccountChannel.Telegram, kind: FactorKind.MessengerIm, victim: "12345", attacker: "99999", },
        {
          channel: AccountChannel.Other,
          kind: null,
          victim: "@victim:example.org",
          attacker: "@attacker:example.org",
        },
      ];

      let n = 0;
      for (const purpose of [AccountTokenPurpose.ResetPassword, AccountTokenPurpose.VerifyEmail,]) {
        for (const { channel, kind, victim, attacker, } of cases) {
          n += 1;
          const userId = `victim-${n}`;
          const email = `victim${n}@example.com`;
          const sent: string[] = [];
          await seedUser(fixture.db, userId, email,);
          if (kind !== null) {
            await seedFactor(fixture.db, userId, kind, victim,);
          }

          const response = await handleAccountCodeRequest({
            request: new Request("http://localhost/api/auth/password/forgot",),
            database: fixture.db,
            bridge: stubBridge(sent,),
            email,
            channel,
            destination: attacker,
            ip: `127.0.1.${n}`,
            limiter: mailLimiter,
            purpose,
          },);

          // Fails closed: generic 503, nothing delivered, no token issued for
          // the attacker handle on any channel/purpose combination.
          expect(response.status,).toBe(503,);
          expect(sent,).toEqual([],);
          const tokens = await fixture.db
            .selectFrom("account_tokens",)
            .select("id",)
            .where("user_id", "=", userId,)
            .execute();

          expect(tokens,).toHaveLength(0,);
        }
      }
    } finally {
      mailLimiter.destroy();
      fixture.sqlite.close();
    }
  });

  test("non-email code with an unverified enrolled factor is not issued", async () => {
    const fixture = await createTestDb();
    const mailLimiter = createAccountMailLimiter();
    try {
      const sent: string[] = [];
      await seedUser(fixture.db, "victim-unverified", "unverified@example.com",);
      await seedFactor(fixture.db, "victim-unverified", FactorKind.MessengerMatrix, "@victim:example.org", null,);
      const response = await handleAccountCodeRequest({
        request: new Request("http://localhost/api/auth/password/forgot",),
        database: fixture.db,
        bridge: stubBridge(sent,),
        email: "unverified@example.com",
        channel: AccountChannel.Matrix,
        destination: "@victim:example.org",
        ip: "127.0.2.1",
        limiter: mailLimiter,
        purpose: AccountTokenPurpose.ResetPassword,
      },);

      expect(response.status,).toBe(503,);
      expect(sent,).toEqual([],);
      const tokens = await fixture.db.selectFrom("account_tokens",).select("id",).execute();
      expect(tokens,).toHaveLength(0,);
    } finally {
      mailLimiter.destroy();
      fixture.sqlite.close();
    }
  });

  test("email channel ignores a caller destination and delivers only to the registered email", async () => {
    const fixture = await createTestDb();
    const mailLimiter = createAccountMailLimiter();
    try {
      const sent: string[] = [];
      await seedUser(fixture.db, "victim-email", "victim@example.com",);
      const response = await handleAccountCodeRequest({
        request: new Request("http://localhost/api/auth/password/forgot",),
        database: fixture.db,
        bridge: stubBridge(sent,),
        email: "victim@example.com",
        channel: AccountChannel.Email,
        destination: "attacker@evil.example",
        ip: "127.0.3.1",
        limiter: mailLimiter,
        purpose: AccountTokenPurpose.ResetPassword,
      },);

      expect(response.status,).toBe(200,);
      expect(sent,).toEqual(["victim@example.com",],);
      const tokens = await fixture.db.selectFrom("account_tokens",).select("id",).execute();
      expect(tokens,).toHaveLength(1,);
    } finally {
      mailLimiter.destroy();
      fixture.sqlite.close();
    }
  });
});
