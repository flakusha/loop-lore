// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { PassThrough, } from "node:stream";

import { readSessionToken, sessionTokenPath, writeSessionToken, } from "../auth/session-token";
import { createLogger, } from "../logger";
import { login, logout, promptPassword, setLoginFetch, whoami, } from "./login";

createLogger({ level: "error", },);

const originalFetch = globalThis.fetch;
const originalStateDir = process.env.LOOP_LORE_STATE_DIR;
const originalInstance = process.env.LOOP_LORE_INSTANCE;
const originalCwd = process.cwd();
const scratch = join(originalCwd, ".tmp",);
const BASE = "http://login.test";

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];
let calls: Call[] = [];

/**
 * @param handler - responder for each requested URL.
 */
function stubFetch(handler: (url: string,) => Response | Promise<Response>,): void {
  const stub = Object.assign(
    async (input: FetchInput, init?: FetchInit,): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push({
        url,
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers,),
        body: init?.body,
      },);

      return handler(url,);
    },
    { preconnect: fetch.preconnect, },
  );

  setLoginFetch(stub,);
}

const ME = { id: "u-1", username: "alice", role: "user", };

beforeEach(() => {
  calls = [];
  mkdirSync(scratch, { recursive: true, },);
  const dir = mkdtempSync(join(scratch, "ll-login-",),);
  process.env.LOOP_LORE_STATE_DIR = dir;
  process.env.LOOP_LORE_INSTANCE = `instance-${Math.random().toString(36,).slice(2,)}`;
  process.chdir(dir,);
},);

afterEach(() => {
  setLoginFetch(originalFetch,);
},);

afterAll(() => {
  process.chdir(originalCwd,);
  if (originalStateDir === undefined) { delete process.env.LOOP_LORE_STATE_DIR; }
  else { process.env.LOOP_LORE_STATE_DIR = originalStateDir; }

  if (originalInstance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
  else { process.env.LOOP_LORE_INSTANCE = originalInstance; }
},);

describe("headless login", () => {
  it("posts credentials, verifies the cookie token, and stores it", async () => {
    stubFetch((url,) => {
      if (url.endsWith("/api/v1/auth/login",)) {
        return new Response("OK", { status: 200, headers: { "set-cookie": "ll_token=jwt-abc; Path=/; HttpOnly", }, },);
      }

      return new Response(JSON.stringify(ME,), { status: 200, headers: { "content-type": "application/json", }, },);
    },);

    const result = await login({ username: "alice", password: "s3cret", apiBase: BASE, },);
    expect(result,).toEqual({ ok: true, data: ME, },);

    const post = calls.find((call,) => call.method === "POST");
    expect(post?.body,).toBe("username=alice&password=s3cret",);
    expect(post?.headers.get("accept",),).toBe("application/json",);
    expect(post?.headers.get("content-type",),).toContain("application/x-www-form-urlencoded",);
    const me = calls.find((call,) => call.url.endsWith("/api/v1/auth/me",));
    expect(me?.headers.get("authorization",),).toBe("Bearer jwt-abc",);
    expect(readSessionToken(),).toBe("jwt-abc",);
    expect(statSync(sessionTokenPath(),).mode & 0o777,).toBe(0o600,);
  });

  it("uses the new login token even when config holds an old one", async () => {
    writeFileSync(join(process.cwd(), "config.toml",), "[tui]\nsessionToken = 'stale-config'\n",);
    stubFetch((url,) => {
      if (url.endsWith("/api/v1/auth/login",)) {
        return new Response("OK", { status: 200, headers: { "set-cookie": "ll_token=jwt-abc", }, },);
      }

      if (url.endsWith("/api/v1/auth/me",)) {
        return new Response(JSON.stringify(ME,), { status: 200, },);
      }

      return new Response("not found", { status: 404, },);
    },);

    expect((await login({ username: "alice", password: "s3cret", apiBase: BASE, },)).ok,).toBe(true,);
    expect(readSessionToken(),).toBe("jwt-abc",);
    expect(calls.find((call,) => call.url.endsWith("/auth/me",))?.headers.get("authorization",),).toBe(
      "Bearer jwt-abc",
    );
  });

  it("does not store anything when the login response has no token", async () => {
    stubFetch(() => new Response("OK", { status: 200, },));
    const result = await login({ username: "alice", password: "s3cret", apiBase: BASE, },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).not.toContain("s3cret",); }
    expect(calls.some((call,) => call.url.endsWith("/api/v1/auth/me",)),).toBe(false,);
    expect(readSessionToken(),).toBeUndefined();
  });

  it("rejects an unverified token without persisting it", async () => {
    stubFetch((url,) => {
      if (url.endsWith("/api/v1/auth/login",)) {
        return new Response("OK", { status: 200, headers: { "set-cookie": "ll_token=jwt-abc", }, },);
      }

      return new Response(JSON.stringify({ error: "unauthorized", },), { status: 401, },);
    },);

    const result = await login({ username: "alice", password: "s3cret", apiBase: BASE, },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).not.toContain("jwt-abc",); }
    expect(readSessionToken(),).toBeUndefined();
  });

  it("network failures point at doctor", async () => {
    setLoginFetch(
      (async () => {
        throw new Error("Unable to connect",);
      }) as unknown as typeof fetch,
    );

    const result = await whoami({ apiBase: BASE, token: "tok", },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("bun run doctor",); }
  });
});

describe("password prompt", () => {
  it("enables readline raw mode on a TTY so the secret is not echoed", async () => {
    const rawModes: boolean[] = [];
    const stream = new PassThrough();
    const input = Object.assign(stream, {
      isTTY: true,
      setRawMode: (mode: boolean,) => {
        rawModes.push(mode,);
      },
    },) as unknown as Parameters<typeof promptPassword>[0];

    const promise = promptPassword(input,);
    stream.write("s3cret\n",);

    expect(await promise,).toBe("s3cret",);
    expect(rawModes.includes(true,),).toBe(true,);
  });

  it("keeps piped stdin working without raw mode", async () => {
    const rawModes: boolean[] = [];
    const stream = new PassThrough();
    const input = Object.assign(stream, {
      isTTY: false,
      setRawMode: (mode: boolean,) => {
        rawModes.push(mode,);
      },
    },) as unknown as Parameters<typeof promptPassword>[0];

    const promise = promptPassword(input,);
    stream.write("piped\n",);

    expect(await promise,).toBe("piped",);
    expect(rawModes,).toEqual([],);
  });
});

describe("headless whoami/logout", () => {
  it("uses the stored token and forgets it on logout", async () => {
    writeSessionToken("stored-token",);
    let authenticated = true;
    stubFetch(() =>
      authenticated
        ? new Response(JSON.stringify(ME,), { status: 200, },)
        : new Response(JSON.stringify({ error: "unauthorized", },), { status: 401, },)
    );

    expect(await whoami({ apiBase: BASE, },),).toEqual({ ok: true, data: ME, },);
    expect(calls[0]?.headers.get("authorization",),).toBe("Bearer stored-token",);

    expect(await logout(),).toEqual({ ok: true, data: true, },);
    expect(readSessionToken(),).toBeUndefined();

    authenticated = false;
    expect((await whoami({ apiBase: BASE, },)).ok,).toBe(false,);
    expect(calls[calls.length - 1]?.headers.get("authorization",),).toBeNull();
  });

  it("formats auth errors without a stray comma and with a login hint", async () => {
    stubFetch(() => new Response(JSON.stringify({ error: "unauthorized", },), { status: 401, },));
    const result = await whoami({ apiBase: BASE, token: "jwt-secret", },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error,).toBe("unauthorized (HTTP 401) — hint: run 'lolo login'",);
      expect(result.error,).not.toContain("jwt-secret",);
    }
  });

  it("hints at login when the auth check has no token", async () => {
    stubFetch(() => new Response(JSON.stringify({ error: "unauthorized", },), { status: 401, },));
    const result = await whoami({ apiBase: BASE, token: undefined, },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("hint: run 'lolo login'",); }
  });

  it("reports a config override instead of claiming logout", async () => {
    writeFileSync(join(process.cwd(), "config.toml",), "[tui]\nsessionToken = 'config-token'\n",);
    writeSessionToken("state-token",);
    stubFetch((url,) =>
      url.endsWith("/api/v1/auth/logout",)
        ? new Response(null, { status: 200, },)
        : new Response("not found", { status: 404, },)
    );

    const result = await logout();

    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error,).toContain("[tui].sessionToken",);
      expect(result.error,).toContain(join(process.cwd(), "config.toml",),);
      expect(result.error,).toContain("--token",);
    }

    expect(calls.find((call,) => call.url.endsWith("/auth/logout",))?.headers.get("authorization",),).toBe(
      "Bearer state-token",
    );

    expect(existsSync(sessionTokenPath(),),).toBe(false,);
    expect(readSessionToken(),).toBe("config-token",);
  });

  it("revokes the server session on an empty 200 before clearing local state", async () => {
    writeSessionToken("stored-token",);
    stubFetch((url,) =>
      url.endsWith("/api/v1/auth/logout",)
        ? new Response(null, { status: 200, },)
        : new Response("not found", { status: 404, },)
    );

    expect(await logout(),).toEqual({ ok: true, data: true, },);

    const call = calls.find((c,) => c.url.endsWith("/auth/logout",));
    expect(call?.method,).toBe("POST",);
    expect(call?.headers.get("authorization",),).toBe("Bearer stored-token",);
    expect(String(call?.body ?? "",),).not.toContain("stored-token",);
    expect(readSessionToken(),).toBeUndefined();
  });

  it("keeps the local token when server revocation fails", async () => {
    writeSessionToken("stored-token",);
    stubFetch(() => new Response(JSON.stringify({ error: "nope", },), { status: 500, },));

    const result = await logout();

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("HTTP 500",); }
    expect(readSessionToken(),).toBe("stored-token",);
  });
});
