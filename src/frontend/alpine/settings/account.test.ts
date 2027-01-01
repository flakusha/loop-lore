// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { accountPanel, type AuthFactor, authRecovery, } from "./account";

/**
 * Resource contract: this file OWNS the shared `globalThis.apiFetch` slot for
 * one test and restores it in `afterEach`. Fresh component state per test.
 */
const g = globalThis as unknown as {
  apiFetch?: (url: string, opts?: RequestInit,) => Promise<Response>;
};

const originalApiFetch = g.apiFetch;
let calls: { url: string; method: string; body: string }[] = [];
let handler: ((url: string, opts?: RequestInit,) => Response | Promise<Response>) | null = null;

beforeEach(() => {
  calls = [];
  handler = null;
  g.apiFetch = async (url, opts,) => {
    calls.push({ url: String(url,), method: opts?.method ?? "GET", body: String(opts?.body ?? "",), },);
    return handler
      ? handler(String(url,), opts,)
      : Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, },),);
  };
},);

afterEach(() => {
  handler = null;
  calls = [];
  g.apiFetch = originalApiFetch;
},);

function factor(overrides: Partial<AuthFactor> = {},): AuthFactor {
  return {
    factorId: "f-1",
    kind: "email",
    target: "a@example.com",
    verifiedAt: 1700000000000,
    createdAt: 1700000000000,
    ...overrides,
  };
}

function route(method: string, suffix: string, payload: unknown,): void {
  const prev = handler;
  handler = (url, opts,) => {
    if ((opts?.method ?? "GET") === method && url.endsWith(suffix,)) {
      return Response.json(payload,);
    }

    return prev ? prev(url, opts,) : Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, },),);
  };
}

describe("accountPanel load", () => {
  test("loads factor list", async () => {
    route("GET", "/auth/factors", { factors: [factor(),], },);
    const s = accountPanel();
    await s.init();
    expect(s.factors,).toHaveLength(1,);
    expect(s.factors[0]?.factorId,).toBe("f-1",);
    expect(s.error,).toBeNull();
  });

  test("load failure sets error state", async () => {
    const s = accountPanel();
    await s.load();
    expect(s.error,).not.toBeNull();
    expect(s.factors,).toHaveLength(0,);
  });

  test("solo identity skips the session-only factor list", async () => {
    route("GET", "/auth/me", { role: "solo", email: "solo@example.com", },);
    const s = accountPanel();
    await s.init();
    expect(s.currentEmail,).toBe("solo@example.com",);
    expect(s.error,).toBeNull();
    expect(calls.some((call,) => call.url.includes("/auth/factors",)),).toBe(false,);
  });
});

describe("accountPanel delivery enrollment", () => {
  test("enroll creates factor then challenge with enroll purpose", async () => {
    route("POST", "/auth/factors", { factorId: "f-9", },);
    route("POST", "/auth/factors/challenge", { challengeId: "c-1", expiresAt: 1, },);
    const s = accountPanel();
    s.enrollKind = "messenger-matrix";
    s.enrollTarget = "@user:example.org";
    await s.enrollDelivery();
    expect(s.pendingFactorId,).toBe("f-9",);
    expect(s.pendingChallengeId,).toBe("c-1",);
    expect(calls[0]?.body,).toContain('"kind":"messenger-matrix"',);
    expect(calls[1]?.body,).toContain('"channel":"messenger"',);
    expect(calls[1]?.body,).toContain('"purpose":"enroll"',);
  });

  test("verifyDelivery posts code with enroll purpose and clears code", async () => {
    route("POST", "/auth/factors/verify", { ok: true, },);
    route("GET", "/auth/factors", { factors: [factor(),], },);
    const s = accountPanel();
    s.pendingChallengeId = "c-1";
    s.enrollCode = "123456";
    await s.verifyDelivery();
    expect(calls[0]?.url,).toContain("/auth/factors/verify",);
    expect(calls[0]?.body,).toContain('"purpose":"enroll"',);
    expect(s.enrollCode,).toBe("",);
    expect(s.pendingChallengeId,).toBeNull();
    expect(s.factors,).toHaveLength(1,);
  });

  test("verifyDelivery without challenge does not call API", async () => {
    const s = accountPanel();
    await s.verifyDelivery();
    expect(s.error,).not.toBeNull();
    expect(calls,).toHaveLength(0,);
  });
});

describe("accountPanel TOTP", () => {
  test("enrollTotp stores secret+uri in memory", async () => {
    route("POST", "/auth/factors/totp/enroll", { factorId: "t-1", secret: "SECRET", otpauthUri: "otpauth://x", },);
    const s = accountPanel();
    await s.enrollTotp();
    expect(s.totpFactorId,).toBe("t-1",);
    expect(s.totpSecret,).toBe("SECRET",);
    expect(s.totpUri,).toContain("otpauth://",);
  });

  test("confirmTotp shows recovery codes once and clears secret", async () => {
    route("POST", "/auth/factors/totp/confirm", { verified: true, recoveryCodes: ["r-1", "r-2",], },);
    route("GET", "/auth/factors", { factors: [], },);
    const s = accountPanel();
    s.totpFactorId = "t-1";
    s.totpSecret = "SECRET";
    s.totpUri = "otpauth://x";
    s.totpCode = "999999";
    await s.confirmTotp();
    expect(s.recoveryCodes,).toEqual(["r-1", "r-2",],);
    expect(s.totpSecret,).toBe("",);
    expect(s.totpUri,).toBe("",);
    expect(s.totpCode,).toBe("",);
    s.acknowledgeRecoveryCodes();
    expect(s.recoveryCodes,).toEqual([],);
  });

  test("disableTotp posts purpose disable", async () => {
    route("POST", "/auth/factors/totp/verify", { ok: true, },);
    route("GET", "/auth/factors", { factors: [], },);
    const s = accountPanel();
    s.disableFactorId = "t-1";
    s.disableCode = "111111";
    await s.disableTotp();
    expect(calls[0]?.body,).toContain('"purpose":"disable"',);
    expect(calls[0]?.body,).toContain('"factorId":"t-1"',);
    expect(s.disableCode,).toBe("",);
    expect(s.disableFactorId,).toBeNull();
  });
});

describe("accountPanel factor delete + password + email verify", () => {
  test("deleteFactor issues DELETE and removes row", async () => {
    route("DELETE", "/auth/factors/f-1", { ok: true, },);
    const s = accountPanel();
    s.factors = [factor(), factor({ factorId: "f-2", },),];
    await s.deleteFactor("f-1",);
    expect(calls[0]?.method,).toBe("DELETE",);
    expect(s.factors.map((f,) => f.factorId),).toEqual(["f-2",],);
  });

  test("changePassword posts passwords and clears them", async () => {
    route("POST", "/auth/password/change", { ok: true, },);
    const s = accountPanel();
    s.currentPassword = "old-secret";
    s.newPassword = "new-secret";
    await s.changePassword();
    expect(calls[0]?.url,).toContain("/auth/password/change",);
    expect(calls[0]?.body,).toContain('"currentPassword":"old-secret"',);
    expect(s.currentPassword,).toBe("",);
    expect(s.newPassword,).toBe("",);
    expect(s.notice,).not.toBeNull();
  });

  test("changePassword wrong current surfaces error and keeps fields cleared-safe", async () => {
    const s = accountPanel();
    s.currentPassword = "wrong";
    s.newPassword = "new-secret";
    await s.changePassword();
    expect(s.error,).not.toBeNull();
  });

  test("requestEmailVerify posts email address", async () => {
    route("POST", "/auth/email/verify/request", { ok: true, },);
    const s = accountPanel();
    s.emailVerifyAddress = "a@example.com";
    await s.requestEmailVerify();
    expect(calls[0]?.body,).toContain('"email":"a@example.com"',);
    expect(s.notice,).not.toBeNull();
  });

  test("destroy clears all sensitive fields", () => {
    const s = accountPanel();
    s.enrollCode = "123";
    s.totpSecret = "S";
    s.totpUri = "U";
    s.totpCode = "9";
    s.recoveryCodes = ["r",];
    s.disableCode = "d";
    s.currentPassword = "c";
    s.newPassword = "n";
    s.emailChangeToken = "tok";
    s.destroy();
    expect(s.enrollCode,).toBe("",);
    expect(s.totpSecret,).toBe("",);
    expect(s.recoveryCodes,).toEqual([],);
    expect(s.currentPassword,).toBe("",);
    expect(s.newPassword,).toBe("",);
    expect(s.emailChangeToken,).toBe("",);
  });
});

describe("accountPanel email change", () => {
  test("init carries currentEmail from /auth/me when present", async () => {
    route("GET", "/auth/me", { id: "u-1", email: "old@example.com", },);
    route("GET", "/auth/factors", { factors: [], },);
    const s = accountPanel();
    await s.init();
    expect(s.currentEmail,).toBe("old@example.com",);
    expect(s.error,).toBeNull();
  });

  test("init leaves currentEmail empty when /auth/me carries no email", async () => {
    route("GET", "/auth/me", { id: "u-1", username: "whoever", },);
    route("GET", "/auth/factors", { factors: [], },);
    const s = accountPanel();
    await s.init();
    expect(s.currentEmail,).toBe("",);
    expect(s.error,).toBeNull();
  });

  test("requestEmailChange posts trimmed newEmail and opens confirm step", async () => {
    route("POST", "/auth/email/change/request", { ok: true, },);
    const s = accountPanel();
    s.newEmail = "  new@example.com ";
    await s.requestEmailChange();
    expect(calls[0]?.url,).toContain("/auth/email/change/request",);
    expect(calls[0]?.body,).toContain('"newEmail":"new@example.com"',);
    expect(s.emailChangePending,).toBe(true,);
    expect(s.notice,).not.toBeNull();
    expect(s.error,).toBeNull();
  });

  test("requestEmailChange 409 surfaces as notice text", async () => {
    handler = () => Promise.reject(Object.assign(new Error("HTTP 409",), { status: 409, },),);
    const s = accountPanel();
    s.newEmail = "taken@example.com";
    await s.requestEmailChange();
    expect(s.notice,).not.toBeNull();
    expect(s.error,).toBeNull();
    expect(s.emailChangePending,).toBe(false,);
  });

  test("confirmEmailChange posts token, swaps currentEmail, clears secrets", async () => {
    route("POST", "/auth/email/change/confirm", { ok: true, },);
    const s = accountPanel();
    s.currentEmail = "old@example.com";
    s.newEmail = "new@example.com";
    s.emailChangeToken = " tok-1 ";
    s.emailChangePending = true;
    await s.confirmEmailChange();
    expect(calls[0]?.url,).toContain("/auth/email/change/confirm",);
    expect(calls[0]?.body,).toContain('"token":"tok-1"',);
    expect(s.currentEmail,).toBe("new@example.com",);
    expect(s.emailChangeToken,).toBe("",);
    expect(s.newEmail,).toBe("",);
    expect(s.emailChangePending,).toBe(false,);
    expect(s.notice,).not.toBeNull();
  });

  test("confirmEmailChange failure surfaces error and keeps token for retry", async () => {
    const s = accountPanel();
    s.newEmail = "new@example.com";
    s.emailChangeToken = "bad-token";
    await s.confirmEmailChange();
    expect(s.error,).not.toBeNull();
    expect(s.emailChangeToken,).toBe("bad-token",);
    expect(s.currentEmail,).toBe("",);
  });
});

describe("authRecovery", () => {
  test("forgot posts email and shows generic notice even on failure", async () => {
    route("POST", "/auth/password/forgot", { ok: true, },);
    const s = authRecovery();
    s.forgotEmail = "a@example.com";
    await s.forgot();
    expect(calls[0]?.url,).toContain("/auth/password/forgot",);
    expect(s.notice,).not.toBeNull();

    handler = null;
    const failing = authRecovery();
    failing.forgotEmail = "ghost@example.com";
    await failing.forgot();
    // Anti-enumeration: identical copy whether or not the account exists.
    expect(failing.notice,).toBe(s.notice,);
    expect(failing.error,).toBeNull();
  });

  test("reset posts token+password and clears them", async () => {
    route("POST", "/auth/password/reset", { ok: true, },);
    const s = authRecovery();
    s.resetToken = "t".repeat(64,);
    s.resetPassword = "new-secret";
    await s.reset();
    expect(calls[0]?.url,).toContain("/auth/password/reset",);
    expect(s.resetToken,).toBe("",);
    expect(s.resetPassword,).toBe("",);
    expect(s.notice,).not.toBeNull();
  });

  test("verifyEmail posts token and clears it", async () => {
    route("POST", "/auth/email/verify", { ok: true, },);
    const s = authRecovery();
    s.emailToken = "v".repeat(64,);
    await s.verifyEmail();
    expect(calls[0]?.url,).toContain("/auth/email/verify",);
    expect(calls[0]?.body,).not.toContain("/request",);
    expect(s.emailToken,).toBe("",);
  });

  test("destroy clears tokens and passwords", () => {
    const s = authRecovery();
    s.resetToken = "t";
    s.resetPassword = "p";
    s.emailToken = "e";
    s.destroy();
    expect(s.resetToken,).toBe("",);
    expect(s.resetPassword,).toBe("",);
    expect(s.emailToken,).toBe("",);
  });
});
