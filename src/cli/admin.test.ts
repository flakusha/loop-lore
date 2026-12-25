// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { mkdtempSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

import { createLogger, } from "../logger";
import { adminHealth, adminStats, adminUsers, adminWatchdog, setAdminFetch, } from "./admin";

createLogger({ level: "error", },);

const BASE = "http://admin.test";
const originalFetch = globalThis.fetch;
const originalBase = process.env.LOOP_LORE_API_BASE_URL;
const originalStateDir = process.env.LOOP_LORE_STATE_DIR;
const originalInstance = process.env.LOOP_LORE_INSTANCE;
const originalCwd = process.cwd();

interface Call {
  url: string;
  method: string;
  headers: Headers;
}

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];
let calls: Call[] = [];

/** @param handler - responder for each requested URL. */
function stubFetch(handler: (url: string,) => Response,): void {
  const stub = Object.assign(
    async (input: FetchInput, init?: FetchInit,): Promise<Response> => {
      const url = String(input,);
      calls.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers,), },);
      return handler(url,);
    },
    { preconnect: fetch.preconnect, },
  );

  setAdminFetch(stub as typeof fetch,);
}

beforeEach(() => {
  calls = [];
  const dir = mkdtempSync(join(tmpdir(), "ll-admin-",),);
  process.env.LOOP_LORE_STATE_DIR = dir;
  process.env.LOOP_LORE_INSTANCE = `admin-${Math.random().toString(36,).slice(2,)}`;
  process.env.LOOP_LORE_API_BASE_URL = BASE;
  process.chdir(dir,);
},);

afterEach(() => {
  setAdminFetch(originalFetch,);
},);

afterAll(() => {
  process.chdir(originalCwd,);
  const restore = (name: string, value: string | undefined,) => {
    if (value === undefined) { delete process.env[name]; }
    else { process.env[name] = value; }
  };

  restore("LOOP_LORE_API_BASE_URL", originalBase,);
  restore("LOOP_LORE_STATE_DIR", originalStateDir,);
  restore("LOOP_LORE_INSTANCE", originalInstance,);
},);

describe("headless admin", () => {
  it("GETs the unversioned health probe with a bearer token", async () => {
    stubFetch(() => Response.json({ status: "ok", providers: [], },));
    const result = await adminHealth({ token: "tok", },);
    expect(result,).toEqual({ ok: true, data: { status: "ok", providers: [], }, },);
    expect(calls[0]?.url,).toBe(`${BASE}/api/health`,);
    expect(calls[0]?.method,).toBe("GET",);
    expect(calls[0]?.headers.get("authorization",),).toBe("Bearer tok",);
  });

  it("GETs admin stats from the v1 admin surface", async () => {
    stubFetch(() => Response.json({ userCount: 3, },));
    const result = await adminStats({ token: "tok", },);
    expect(result,).toEqual({ ok: true, data: { userCount: 3, }, },);
    expect(calls[0]?.url,).toBe(`${BASE}/api/v1/admin/stats`,);
  });

  it("watchdog tails five events by default and honours an explicit limit", async () => {
    stubFetch(() => Response.json({ items: [], },));
    await adminWatchdog({ token: "tok", },);
    expect(calls[0]?.url,).toBe(`${BASE}/api/v1/admin/watchdog/events?limit=5`,);

    await adminWatchdog({ token: "tok", limit: "20", },);
    expect(calls[1]?.url,).toContain("limit=20",);
  });

  it("users forwards only the filters that were supplied", async () => {
    stubFetch(() => Response.json({ items: [], total: 0, },));
    await adminUsers({ token: "tok", page: "2", q: "ali", role: "admin", },);
    expect(calls[0]?.url,).toBe(
      `${BASE}/api/v1/admin/users?page=2&q=ali&role=admin`,
    );

    await adminUsers({ token: "tok", },);
    expect(calls[1]?.url,).toBe(`${BASE}/api/v1/admin/users`,);
  });

  it("surfaces the server error without echoing the token", async () => {
    stubFetch(() => Response.json({ error: "admin.system required", }, { status: 403, },));
    const result = await adminStats({ token: "secret-token", },);
    expect(result,).toEqual({ ok: false, error: "admin.system required", status: 403, },);
    expect(JSON.stringify(result,),).not.toContain("secret-token",);
  });

  it("returns a usable error for a non-JSON response", async () => {
    stubFetch(() => new Response("<html>proxy</html>", { status: 200, },));
    const result = await adminHealth({ token: "tok", },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("not valid JSON",); }
  });
});
