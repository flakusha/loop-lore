// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { mkdtempSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

import { createLogger, } from "../logger";
import { addByokKey, deleteByokKey, listByokKeys, setByokFetch, } from "./byok";

createLogger({ level: "error", },);

const originalFetch = globalThis.fetch;
const originalStateDir = process.env.LOOP_LORE_STATE_DIR;
const originalInstance = process.env.LOOP_LORE_INSTANCE;
const originalCwd = process.cwd();
const BASE = "http://byok.test";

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

  setByokFetch(stub,);
}

beforeEach(() => {
  calls = [];
  const dir = mkdtempSync(join(tmpdir(), "ll-byok-",),);
  process.env.LOOP_LORE_STATE_DIR = dir;
  process.env.LOOP_LORE_INSTANCE = `instance-${Math.random().toString(36,).slice(2,)}`;
  process.chdir(dir,);
},);

afterEach(() => {
  setByokFetch(originalFetch,);
},);

afterAll(() => {
  process.chdir(originalCwd,);
  if (originalStateDir === undefined) { delete process.env.LOOP_LORE_STATE_DIR; }
  else { process.env.LOOP_LORE_STATE_DIR = originalStateDir; }

  if (originalInstance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
  else { process.env.LOOP_LORE_INSTANCE = originalInstance; }
},);

describe("headless BYOK", () => {
  it("lists only provider names and timestamps, with a Bearer token", async () => {
    stubFetch(() =>
      new Response(
        JSON.stringify([
          { provider_name: "openai", created_at: "2026-01-01", updated_at: "2026-02-01", api_key: "must-not-leak", },
        ],),
        { status: 200, },
      )
    );

    const result = await listByokKeys({ apiBase: BASE, token: "tok", },);
    expect(result,).toEqual({
      ok: true,
      data: [{ provider: "openai", createdAt: "2026-01-01", updatedAt: "2026-02-01", },],
    },);

    expect(JSON.stringify(result,),).not.toContain("must-not-leak",);
    expect(calls[0]?.headers.get("authorization",),).toBe("Bearer tok",);
  });

  it("posts name/provider/api_key without echoing the key", async () => {
    stubFetch(() => new Response(JSON.stringify({ ok: true, provider: "openai", },), { status: 200, },));

    const result = await addByokKey({ provider: "openai", key: "sk-secret", apiBase: BASE, token: "tok", },);
    expect(result,).toEqual({ ok: true, data: { provider: "openai", }, },);
    expect(JSON.parse(String(calls[0]?.body,),),).toEqual({
      name: "openai",
      provider: "openai",
      api_key: "sk-secret",
    },);

    expect(calls[0]?.method,).toBe("POST",);
  });

  it("deletes an encoded provider key and maps 204 to success", async () => {
    stubFetch(() => new Response(null, { status: 204, },));
    const result = await deleteByokKey({ provider: "my provider/x", apiBase: BASE, token: "tok", },);
    expect(result,).toEqual({ ok: true, data: true, },);
    expect(calls[0]?.url,).toBe(`${BASE}/api/v1/user-api-keys/my%20provider%2Fx`,);
    expect(calls[0]?.method,).toBe("DELETE",);
  });

  it("returns the server error without a secret", async () => {
    stubFetch(() => new Response(JSON.stringify({ error: "Unknown provider", },), { status: 400, },));
    const result = await addByokKey({ provider: "ghost", key: "sk-secret", apiBase: BASE, token: "tok", },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error,).toBe("Unknown provider",);
      expect(result.error,).not.toContain("sk-secret",);
    }
  });

  it("prefers a live env base over an explicit apiBase", async () => {
    const key = "LOOP_LORE_API_BASE_URL";
    const original = process.env[key];
    process.env[key] = "http://env-wins.test";
    try {
      stubFetch(() => new Response("[]", { status: 200, },));
      await listByokKeys({ apiBase: BASE, token: "tok", },);
      expect(calls[0]?.url.startsWith("http://env-wins.test/",),).toBe(true,);
    } finally {
      if (original === undefined) { delete process.env[key]; }
      else { process.env[key] = original; }
    }
  });
});
