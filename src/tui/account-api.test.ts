// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Wire contract for the account/BYOK calls: cookie token, form body, no secret echo. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchFailure, FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import {
  addUserKey,
  challengeDeliveryFactor,
  changeEmailConfirm,
  changeEmailRequest,
  changePassword,
  claimSoloAccount,
  confirmTotp,
  deleteAuthFactor,
  deleteUserKey,
  disableTotp,
  enrollDeliveryFactor,
  enrollTotp,
  listAuthFactors,
  listUserKeyProviders,
  listUserKeys,
  llTokenFromCookies,
  loadMe,
  login,
  logout,
  requestEmailVerify,
  requestPasswordReset,
  resetPassword,
  setFetch,
  verifyEnroll,
} from "./account-api";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];

function stubBy(result: (url: string,) => Promise<FetchResult<unknown>>,): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return result(url,) as Promise<FetchResult<T>>;
    },
  );
}

function ok<T,>(data: T, headers = new Headers(),): Promise<FetchResult<T>> {
  return Promise.resolve({ ok: true, data, status: 200, headers, },);
}

function fail(status: number,): Promise<FetchResult<never>> {
  return Promise.resolve({ ok: false, error: new Error(`body: secret`,), status, headers: new Headers(), },);
}

function failWithBody(status: number, body: unknown,): Promise<FetchResult<never>> {
  const error = new Error(`HTTP ${status}: Bad Request`,) as FetchFailure;
  error.body = body;
  return Promise.resolve({ ok: false, error, status, headers: new Headers(), },);
}

afterEach(() => {
  setFetch(safeFetch,);
  calls.length = 0;
},);

describe("account-api", () => {
  it("extracts ll_token from a combined cookie header", () => {
    expect(llTokenFromCookies("other=x; ll_token=abc.def; Path=/",),).toBe("abc.def",);
    expect(llTokenFromCookies("other=x",),).toBeUndefined();
  });

  it("posts form credentials and reads the token from Set-Cookie only", async () => {
    stubBy(() => ok("OK", new Headers({ "Set-Cookie": "other=x; ll_token=tok-abc; Path=/", },),));
    expect(await login({ username: "alice", password: "hunter2", },),).toEqual({
      ok: true,
      data: { token: "tok-abc", },
    },);

    expect(calls[0]!.url,).toContain("/api/v1/auth/login",);
    expect(calls[0]!.options.method,).toBe("POST",);
    expect(calls[0]!.options.body,).toBe("username=alice&password=hunter2",);
    expect(calls[0]!.options.headers,).toEqual({ "content-type": "application/x-www-form-urlencoded", },);
    expect(calls[0]!.options.parseJson,).toBe(false,);
  });

  it("maps auth failures without surfacing the response body", async () => {
    stubBy(() => fail(429,));
    expect(await login({ username: "a", password: "b", },),).toEqual({
      ok: false,
      error: "Too many attempts — try again later",
      status: 429,
    },);

    stubBy(() => fail(401,));
    expect(await loadMe("tok",),).toEqual({
      ok: false,
      error: "Session expired — sign in again",
      status: 401,
    },);
  });

  it("posts logout with the bearer token and accepts an empty 200", async () => {
    setFetch(
      <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
        calls.push({ url, options: options ?? {}, },);
        return safeFetch<T>(url, {
          ...options,
          fetchImpl: (() => Promise.resolve(new Response("", { status: 200, },),)) as unknown as typeof fetch,
        },);
      },
    );

    expect(await logout("tok",),).toEqual({ ok: true, data: true, },);
    expect(calls[0]!.url,).toContain("/api/v1/auth/logout",);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
    expect(calls[0]!.options.parseJson,).toBe(false,);
  });

  it("accepts both the array and {data} list envelopes", async () => {
    stubBy(() => ok([{ provider_name: "openai", created_at: "now", },],));
    expect((await listUserKeys("tok",)).ok,).toBe(true,);
    stubBy(() => ok({ data: [{ provider_name: "sdcpp", },], },));
    const result = await listUserKeys("tok",);
    expect(result.ok && result.data.map((key,) => key.provider_name),).toEqual(["sdcpp",],);
  });

  it("stores provider + secret in the POST body and deletes by encoded provider", async () => {
    stubBy(() => ok(true,));
    expect((await addUserKey({ provider: "my/prov", apiKey: "sk-secret", sessionToken: "tok", },)).ok,).toBe(true,);
    expect(calls[0]!.options.body,).toEqual({
      name: "my/prov",
      provider: "my/prov",
      api_key: "sk-secret",
    },);

    await deleteUserKey({ provider: "my/prov", sessionToken: "tok", },);
    expect(calls[1]!.url,).toContain("/user-api-keys/my%2Fprov",);
    expect(calls[1]!.options.method,).toBe("DELETE",);
  });

  it("loads the configured provider names from the providers endpoint", async () => {
    stubBy(() => ok({ providers: ["openai", "sdcpp",], },));
    expect(await listUserKeyProviders("tok",),).toEqual({
      ok: true,
      data: ["openai", "sdcpp",],
    },);

    expect(calls[0]!.url,).toContain("/api/v1/user-api-keys/providers",);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("surfaces a sanitized 400 reason from addUserKey without echoing the key", async () => {
    stubBy(() =>
      failWithBody(400, {
        error: "<b>Unknown provider</b>   typo\nsk-secret",
        code: "UNKNOWN_PROVIDER",
        meta: {},
      },)
    );

    const result = await addUserKey({ provider: "typo", apiKey: "sk-secret", sessionToken: "tok", },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error,).toBe("Unknown provider typo [redacted]",);
      expect(result.error,).not.toContain("<b>",);
      expect(calls[0]!.options.includeErrorBody,).toBe(true,);
      expect(result.error,).not.toContain("sk-secret",);
      expect(result.status,).toBe(400,);
    }
  });

  it("claims the solo account via POST and maps the response", async () => {
    stubBy(() => ok({ ok: true, userId: "u1", username: "alice", displayName: "Alice", role: "admin", },));

    expect(await claimSoloAccount({ username: "alice", password: "pw-secret", },),).toEqual({
      ok: true,
      data: { userId: "u1", username: "alice", displayName: "Alice", role: "admin", },
    },);

    expect(calls[0]!.url,).toContain("/api/v1/auth/claim-solo",);
    expect(calls[0]!.options.method,).toBe("POST",);
    expect(calls[0]!.options.body,).toEqual({ username: "alice", password: "pw-secret", },);
    expect(calls[0]!.options.includeErrorBody,).toBe(true,);
  });

  it("redacts the submitted password from claim failures", async () => {
    stubBy(() => failWithBody(400, { error: "Duplicate alice pw-secret", },));
    expect(await claimSoloAccount({ username: "alice", password: "pw-secret", },),).toEqual({
      ok: false,
      error: "Duplicate alice [redacted]",
      status: 400,
    },);
  });

  it("lists factors from the {factors} envelope", async () => {
    stubBy(() => ok({ factors: [{ factorId: "f1", kind: "totp", target: null, verifiedAt: 1, createdAt: 2, },], },));
    expect(await listAuthFactors("tok",),).toEqual({
      ok: true,
      data: [{ factorId: "f1", kind: "totp", target: null, verifiedAt: 1, createdAt: 2, },],
    },);

    expect(calls[0]!.url,).toContain("/api/v1/auth/factors",);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("enrolls, challenges and verifies a delivery factor", async () => {
    stubBy(() => ok({ factorId: "f9", },));
    expect(await enrollDeliveryFactor({ sessionToken: "tok", kind: "email", target: "a@b.c", },),).toEqual({
      ok: true,
      data: { factorId: "f9", },
    },);

    expect(calls.at(-1,)!.options.body,).toEqual({ kind: "email", target: "a@b.c", },);
    stubBy(() => ok({ challengeId: "ch1", expiresAt: 99, },));
    expect(
      await challengeDeliveryFactor({
        sessionToken: "tok",
        factorId: "f9",
        channel: "email",
        destination: "a@b.c",
        purpose: "enroll",
      },),
    ).toEqual({ ok: true, data: { challengeId: "ch1", expiresAt: 99, }, },);

    expect(calls.at(-1,)!.options.body,).toEqual({
      factorId: "f9",
      channel: "email",
      destination: "a@b.c",
      purpose: "enroll",
    },);

    stubBy(() => ok({ verified: true, },));
    expect((await verifyEnroll({ sessionToken: "tok", challengeId: "ch1", code: "123456", purpose: "enroll", },)).ok,)
      .toBe(true,);

    expect(calls.at(-1,)!.url,).toContain("/auth/factors/verify",);
    expect(calls.at(-1,)!.options.body,).toEqual({ challengeId: "ch1", code: "123456", purpose: "enroll", },);
  });

  it("redacts codes and destinations from delivery failures", async () => {
    stubBy(() => failWithBody(400, { error: "bad code 123456 for a@b.c", },));
    const result = await verifyEnroll({ sessionToken: "tok", challengeId: "ch1", code: "123456", purpose: "enroll", },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).not.toContain("123456",); }
  });

  it("enrolls and confirms TOTP, returning one-time secrets only as data", async () => {
    stubBy(() =>
      ok({ factorId: "t1", secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/x?secret=JBSWY3DPEHPK3PXP", },)
    );

    expect(await enrollTotp("tok",),).toEqual({
      ok: true,
      data: { factorId: "t1", secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/x?secret=JBSWY3DPEHPK3PXP", },
    },);

    expect(calls.at(-1,)!.url,).toContain("/auth/factors/totp/enroll",);
    stubBy(() => ok({ verified: true, recoveryCodes: ["rc-1",], },));
    expect(await confirmTotp({ sessionToken: "tok", factorId: "t1", code: "222222", },),).toEqual({
      ok: true,
      data: { verified: true, recoveryCodes: ["rc-1",], },
    },);

    expect(calls.at(-1,)!.options.body,).toEqual({ factorId: "t1", code: "222222", },);
  });

  it("redacts otpauth URIs and codes from TOTP failures", async () => {
    stubBy(() => failWithBody(400, { error: "code 222222 otpauth://totp/x?secret=ABC", },));
    const result = await confirmTotp({ sessionToken: "tok", factorId: "t1", code: "222222", },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error,).not.toContain("222222",);
      expect(result.error,).not.toContain("otpauth://",);
    }
  });

  it("disables TOTP via purpose=disable and deletes factors by encoded id", async () => {
    stubBy(() => ok({ disabled: true, },));
    expect(await disableTotp({ sessionToken: "tok", factorId: "t1", code: "333333", },),).toEqual({
      ok: true,
      data: true,
    },);

    expect(calls.at(-1,)!.url,).toContain("/auth/factors/totp/verify",);
    expect(calls.at(-1,)!.options.body,).toEqual({ factorId: "t1", code: "333333", purpose: "disable", },);
    stubBy(() => ok({ ok: true, },));
    expect((await deleteAuthFactor({ sessionToken: "tok", factorId: "a/b", },)).ok,).toBe(true,);
    expect(calls.at(-1,)!.url,).toContain("/auth/factors/a%2Fb",);
    expect(calls.at(-1,)!.options.method,).toBe("DELETE",);
  });

  it("changes password with both secrets redacted on failure", async () => {
    stubBy(() => ok({ ok: true, },));
    expect((await changePassword({ sessionToken: "tok", currentPassword: "old-pw", newPassword: "new-pw", },)).ok,)
      .toBe(true,);

    expect(calls.at(-1,)!.url,).toContain("/auth/password/change",);
    expect(calls.at(-1,)!.options.body,).toEqual({ currentPassword: "old-pw", newPassword: "new-pw", },);
    stubBy(() => failWithBody(400, { error: "old-pw vs new-pw rejected", },));
    const result = await changePassword({ sessionToken: "tok", currentPassword: "old-pw", newPassword: "new-pw", },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error,).not.toContain("old-pw",);
      expect(result.error,).not.toContain("new-pw",);
    }
  });

  it("requests and completes a password reset without leaking token/password", async () => {
    stubBy(() => ok({ ok: true, },));
    expect((await requestPasswordReset("a@b.c",)).ok,).toBe(true,);
    expect(calls.at(-1,)!.url,).toContain("/auth/password/forgot",);
    expect(calls.at(-1,)!.options.body,).toEqual({ email: "a@b.c", },);
    expect((await resetPassword({ token: "tok-1", newPassword: "new-pw", },)).ok,).toBe(true,);
    expect(calls.at(-1,)!.url,).toContain("/auth/password/reset",);
    expect(calls.at(-1,)!.options.body,).toEqual({ token: "tok-1", password: "new-pw", },);
    stubBy(() => failWithBody(400, { error: "tok-1 new-pw invalid", },));
    const result = await resetPassword({ token: "tok-1", newPassword: "new-pw", },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error,).not.toContain("tok-1",);
      expect(result.error,).not.toContain("new-pw",);
    }
  });

  it("requests email verification", async () => {
    stubBy(() => ok({ ok: true, },));
    expect((await requestEmailVerify({ sessionToken: "tok", email: "a@b.c", },)).ok,).toBe(true,);
    expect(calls.at(-1,)!.url,).toContain("/auth/email/verify/request",);
    expect(calls.at(-1,)!.options.body,).toEqual({ email: "a@b.c", },);
  });

  it("requests and confirms a recovery email change without leaking email/token", async () => {
    stubBy(() => ok({ ok: true, },));
    expect((await changeEmailRequest({ sessionToken: "tok", newEmail: "new@b.c", },)).ok,).toBe(true,);
    expect(calls.at(-1,)!.url,).toContain("/auth/email/change/request",);
    expect(calls.at(-1,)!.options.method,).toBe("POST",);
    expect(calls.at(-1,)!.options.auth,).toEqual({ sessionToken: "tok", },);
    expect(calls.at(-1,)!.options.body,).toEqual({ newEmail: "new@b.c", },);
    expect((await changeEmailConfirm({ sessionToken: "tok", token: "tok-9", },)).ok,).toBe(true,);
    expect(calls.at(-1,)!.url,).toContain("/auth/email/change/confirm",);
    expect(calls.at(-1,)!.options.body,).toEqual({ token: "tok-9", },);
    stubBy(() => failWithBody(409, { error: "new@b.c tok-9 taken", },));
    const reqResult = await changeEmailRequest({ sessionToken: "tok", newEmail: "new@b.c", },);
    expect(reqResult.ok,).toBe(false,);
    if (!reqResult.ok) {
      expect(reqResult.error,).not.toContain("new@b.c",);
      expect(reqResult.status,).toBe(409,);
    }

    const confirmResult = await changeEmailConfirm({ sessionToken: "tok", token: "tok-9", },);
    expect(confirmResult.ok,).toBe(false,);
    if (!confirmResult.ok) { expect(confirmResult.error,).not.toContain("tok-9",); }
  });
});
