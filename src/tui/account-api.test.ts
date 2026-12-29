// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Wire contract for the account/BYOK calls: cookie token, form body, no secret echo. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchFailure, FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import {
  addUserKey,
  claimSoloAccount,
  deleteUserKey,
  listUserKeyProviders,
  listUserKeys,
  llTokenFromCookies,
  loadMe,
  login,
  logout,
  setFetch,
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
});
