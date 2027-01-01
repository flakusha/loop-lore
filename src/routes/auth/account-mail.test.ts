// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct unit tests for sendAccountMail: unconfigured bridge, successful
 * delivery through a stub bridge, and typed bridge failures. No SMTP.
 */
import { describe, expect, test, } from "bun:test";
import type { MessageBridge, } from "../../integrations/bridge";
import { createTestDb, } from "../../test-utils/create-test-db";
import { sendAccountMail, } from "./account-mail";

function stubBridge(
  outcome: { ok: true } | { ok: false; message: string },
  seen: Array<{ to: string; body: string }>,
): MessageBridge {
  return {
    send: async (to: string, message: { body: string; id: string },) => {
      seen.push({ to, body: message.body, },);
      return outcome.ok
        ? { ok: true, adapter: "email", id: message.id, idempotencyKey: message.id, }
        : { ok: false, message: outcome.message, };
    },
  } as unknown as MessageBridge;
}

describe("sendAccountMail", () => {
  test("unconfigured bridge fails closed", async () => {
    const fixture = await createTestDb();
    try {
      const result = await sendAccountMail({
        database: fixture.db,
        bridge: undefined,
        to: "alice@example.com",
        subject: "Code",
        body: "token",
      },);

      expect(result,).toEqual({ ok: false, message: "Email delivery is not configured", },);
    } finally {
      fixture.sqlite.close();
    }
  });

  test("delivers through the bridge with the subject as the first body line", async () => {
    const fixture = await createTestDb();
    try {
      const seen: Array<{ to: string; body: string }> = [];
      const result = await sendAccountMail({
        database: fixture.db,
        bridge: stubBridge({ ok: true, }, seen,),
        to: "alice@example.com",
        subject: "Verify",
        body: "token-body",
        now: () => 1_800_000_000_000,
      },);

      expect(result,).toEqual({ ok: true, },);
      expect(seen,).toHaveLength(1,);
      expect(seen[0]?.to,).toBe("alice@example.com",);
      expect(seen[0]?.body.startsWith("Verify\n\ntoken-body",),).toBe(true,);
    } finally {
      fixture.sqlite.close();
    }
  });

  test("surfaces bridge failures as a typed result", async () => {
    const fixture = await createTestDb();
    try {
      const seen: Array<{ to: string; body: string }> = [];
      const result = await sendAccountMail({
        database: fixture.db,
        bridge: stubBridge({ ok: false, message: "SMTP down", }, seen,),
        to: "alice@example.com",
        subject: "Verify",
        body: "token-body",
      },);

      expect(result,).toEqual({ ok: false, message: "SMTP down", },);
    } finally {
      fixture.sqlite.close();
    }
  });
});
