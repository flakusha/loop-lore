// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { mkdtempSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

import { createLogger, } from "../logger";
import {
  cancelQueueTurn,
  decideEscalation,
  harnessEscalations,
  harnessPermissions,
  harnessQueue,
  harnessRun,
  harnessRuns,
  harnessStats,
  harnessUsage,
  setHarnessFetch,
} from "./harness";

createLogger({ level: "error", },);

const BASE = "http://harness.test";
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

  setHarnessFetch(stub as typeof fetch,);
}

beforeEach(() => {
  calls = [];
  const dir = mkdtempSync(join(tmpdir(), "ll-harness-",),);
  process.env.LOOP_LORE_STATE_DIR = dir;
  process.env.LOOP_LORE_INSTANCE = `harness-${Math.random().toString(36,).slice(2,)}`;
  process.env.LOOP_LORE_API_BASE_URL = BASE;
  process.chdir(dir,);
},);

afterEach(() => {
  setHarnessFetch(originalFetch,);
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

describe("headless harness", () => {
  it("GETs each read surface on the v1 path with the bearer token", async () => {
    stubFetch(() => Response.json({ items: [], },));
    const reads = [
      harnessRuns({ token: "tok", },),
      harnessRun({ token: "tok", runId: "run-1", },),
      harnessStats({ token: "tok", },),
      harnessUsage({ token: "tok", },),
      harnessPermissions({ token: "tok", },),
      harnessQueue({ token: "tok", },),
      harnessEscalations({ token: "tok", },),
    ];

    for (const result of reads) { expect((await result).ok,).toBe(true,); }
    expect(calls.map((call,) => call.url),).toEqual([
      `${BASE}/api/v1/harness/runs`,
      `${BASE}/api/v1/harness/runs/run-1`,
      `${BASE}/api/v1/harness/stats`,
      `${BASE}/api/v1/harness/usage`,
      `${BASE}/api/v1/harness/permissions`,
      `${BASE}/api/v1/harness/queue`,
      `${BASE}/api/v1/harness/escalations`,
    ],);

    for (const call of calls) {
      expect(call.method,).toBe("GET",);
      expect(call.headers.get("authorization",),).toBe("Bearer tok",);
    }
  });

  it("forwards run filters with the route's camelCase keys", async () => {
    stubFetch(() => Response.json({ items: [], },));
    await harnessRuns({ token: "tok", limit: "3", taskType: "codex", result: "ok", turnId: "turn-1", },);
    expect(calls[0]?.url,).toBe(
      `${BASE}/api/v1/harness/runs?limit=3&taskType=codex&result=ok&turnId=turn-1`,
    );
  });

  it("forwards queue filters with the route's camelCase keys", async () => {
    stubFetch(() => Response.json({ items: [], occupancy: {}, },));
    await harnessQueue({ token: "tok", limit: "2", batchId: "batch-1", },);
    expect(calls[0]?.url,).toBe(`${BASE}/api/v1/harness/queue?limit=2&batchId=batch-1`,);
  });

  it("encodes ids when building run and mutation paths", async () => {
    stubFetch(() => Response.json({ ok: true, },));
    await harnessRun({ token: "tok", runId: "a/b", },);
    expect(calls[0]?.url,).toBe(`${BASE}/api/v1/harness/runs/a%2Fb`,);

    await cancelQueueTurn({ token: "tok", id: "a/b", },);
    expect(calls[1]?.url,).toBe(`${BASE}/api/v1/harness/queue/turns/a%2Fb/cancel`,);
  });

  it("POSTs the two explicit mutations", async () => {
    stubFetch(() => Response.json({ ok: true, },));
    const cancel = await cancelQueueTurn({ token: "tok", id: "turn-1", },);
    expect(cancel,).toEqual({ ok: true, data: { ok: true, }, },);
    expect(calls[0]?.method,).toBe("POST",);

    const approve = await decideEscalation({ token: "tok", id: "esc-1", decision: "approve", },);
    expect(approve.ok,).toBe(true,);
    expect(calls[1]?.url,).toBe(`${BASE}/api/v1/harness/escalations/esc-1/approve`,);
    expect(calls[1]?.method,).toBe("POST",);
  });

  it("maps a conflict response to a result with the server message and status", async () => {
    stubFetch(() => Response.json({ error: "turn already dispatched", }, { status: 409, },));
    const result = await cancelQueueTurn({ token: "secret-token", id: "turn-1", },);
    expect(result,).toEqual({ ok: false, error: "turn already dispatched", status: 409, },);
    expect(JSON.stringify(result,),).not.toContain("secret-token",);
  });

  it("returns a transport error instead of throwing", async () => {
    setHarnessFetch(
      (async () => {
        throw new Error("socket closed",);
      }) as unknown as typeof fetch,
    );

    const result = await harnessStats({ token: "tok", },);
    expect(result,).toEqual({ ok: false, error: "socket closed", },);
  });
});
