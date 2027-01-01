// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { mkdtempSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

import { createLogger, } from "../logger";
import {
  cancelHarnessTurn,
  cancelQueueTurn,
  decideEscalation,
  decideHarnessPermission,
  enqueueHarnessTurn,
  harnessCheckReport,
  harnessEscalations,
  harnessModels,
  harnessPermissions,
  harnessQueue,
  harnessReportPost,
  harnessReports,
  harnessRun,
  harnessRuns,
  harnessSettingsGet,
  harnessSettingsSet,
  harnessStats,
  harnessUsage,
  interruptQueueTurn,
  reprioritiseQueueTurn,
  setHarnessFetch,
} from "./harness";
import { callText, } from "./harness-client";

import {
  harnessNonprogrammingAck,
  harnessProfileAdd,
  harnessProfileDelete,
  harnessProfileEdit,
} from "./harness-profiles";
import {
  harnessProject,
  harnessProjectDelete,
  harnessProjectEnrol,
  harnessProjectHeartbeat,
  harnessProjectInstances,
  harnessProjects,
  harnessProjectWorktree,
  harnessProjectWorktrees,
} from "./harness-projects";
import {
  harnessTranscriptImport,
  harnessTranscriptImportGet,
  harnessTranscriptPreview,
  harnessTranscriptSessions,
  harnessTranscriptSources,
} from "./harness-transcripts";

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
    await harnessRuns({
      token: "tok",
      limit: "3",
      taskType: "codex",
      result: "ok",
      turnId: "turn-1",
      model: "gpt-5",
      profile: "omp",
    },);

    expect(calls[0]?.url,).toBe(
      `${BASE}/api/v1/harness/runs?limit=3&taskType=codex&result=ok&turnId=turn-1&model=gpt-5&profile=omp`,
    );
  });

  it("forwards queue filters with the route's camelCase keys", async () => {
    stubFetch(() => Response.json({ items: [], occupancy: {}, },));
    await harnessQueue({ token: "tok", limit: "2", batchId: "batch-1", status: "queued", },);
    expect(calls[0]?.url,).toBe(
      `${BASE}/api/v1/harness/queue?limit=2&batchId=batch-1&status=queued`,
    );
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

    const allow = await decideHarnessPermission({ token: "tok", id: "perm/1", decision: "approve", },);
    expect(allow,).toEqual({ ok: true, data: { ok: true, }, },);
    expect(calls[2]?.url,).toBe(`${BASE}/api/v1/harness/permissions/perm%2F1/approve`,);
    expect(calls[2]?.method,).toBe("POST",);

    const deny = await decideHarnessPermission({ token: "tok", id: "perm-2", decision: "deny", },);
    expect(deny.ok,).toBe(true,);
    expect(calls[3]?.url,).toBe(`${BASE}/api/v1/harness/permissions/perm-2/deny`,);
    expect(calls[3]?.method,).toBe("POST",);
  });

  it("passes a 403 from permission decisions through without special-casing", async () => {
    stubFetch(() => Response.json({ error: "not your permission ask", }, { status: 403, },));
    const result = await decideHarnessPermission({ token: "tok", id: "p1", decision: "deny", },);
    expect(result,).toEqual({ ok: false, error: "not your permission ask", status: 403, },);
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

  it("POSTs queue enqueue with the expected body shape", async () => {
    const bodies: unknown[] = [];
    const stub = Object.assign(
      async (input: FetchInput, init?: FetchInit,): Promise<Response> => {
        calls.push({ url: String(input,), method: init?.method ?? "GET", headers: new Headers(init?.headers,), },);
        bodies.push(typeof init?.body === "string" ? JSON.parse(init.body,) : undefined,);
        return Response.json({ batchId: "b1", turnIds: ["t1",], },);
      },
      { preconnect: fetch.preconnect, },
    );

    setHarnessFetch(stub as typeof fetch,);

    const result = await enqueueHarnessTurn({
      token: "tok",
      batchId: "batch-1",
      turns: [{
        profile: "default",
        prompt: "fix it",
        chatId: "chat-1",
        actorId: "actor-1",
        model: "gpt-5",
        effort: "high",
        priority: 3,
        turnKey: "k1",
        personaId: "p1",
        deadline: "2026-12-29T12:00:00Z",
        worktreeRef: "parity-w0-1229",
      },],
    },);

    expect(result.ok,).toBe(true,);
    expect(calls[0]?.url,).toBe(`${BASE}/api/v1/harness/queue`,);
    expect(calls[0]?.method,).toBe("POST",);
    expect(calls[0]?.headers.get("content-type",),).toBe("application/json",);
    expect(bodies[0],).toEqual({
      batchId: "batch-1",
      turns: [{
        profile: "default",
        prompt: "fix it",
        chatId: "chat-1",
        actorId: "actor-1",
        model: "gpt-5",
        effort: "high",
        priority: 3,
        turnKey: "k1",
        personaId: "p1",
        deadline: "2026-12-29T12:00:00Z",
        worktreeRef: "parity-w0-1229",
      },],
    },);
  });

  it("POSTs queue priority and interrupt with encoded ids", async () => {
    const bodies: unknown[] = [];
    const stub = Object.assign(
      async (input: FetchInput, init?: FetchInit,): Promise<Response> => {
        calls.push({ url: String(input,), method: init?.method ?? "GET", headers: new Headers(init?.headers,), },);
        bodies.push(typeof init?.body === "string" ? JSON.parse(init.body,) : undefined,);
        return Response.json({ ok: true, },);
      },
      { preconnect: fetch.preconnect, },
    );

    setHarnessFetch(stub as typeof fetch,);

    await reprioritiseQueueTurn({ token: "tok", id: "a/b", priority: 9, },);
    await interruptQueueTurn({ token: "tok", id: "turn-2", reason: "stop", },);
    await interruptQueueTurn({ token: "tok", id: "turn-3", },);

    expect(calls[0]?.url,).toBe(`${BASE}/api/v1/harness/queue/turns/a%2Fb/priority`,);
    expect(calls[0]?.method,).toBe("POST",);
    expect(bodies[0],).toEqual({ priority: 9, },);
    expect(calls[1]?.url,).toBe(`${BASE}/api/v1/harness/queue/turns/turn-2/interrupt`,);
    expect(bodies[1],).toEqual({ reason: "stop", },);
    expect(calls[2]?.url,).toBe(`${BASE}/api/v1/harness/queue/turns/turn-3/interrupt`,);
    expect(bodies[2],).toBeUndefined();
  });

  it("POSTs direct turn cancel and GETs models/settings/reports", async () => {
    const bodies: unknown[] = [];
    const stub = Object.assign(
      async (input: FetchInput, init?: FetchInit,): Promise<Response> => {
        calls.push({ url: String(input,), method: init?.method ?? "GET", headers: new Headers(init?.headers,), },);
        bodies.push(typeof init?.body === "string" ? JSON.parse(init.body,) : undefined,);
        return Response.json({ ok: true, },);
      },
      { preconnect: fetch.preconnect, },
    );

    setHarnessFetch(stub as typeof fetch,);

    await cancelHarnessTurn({ token: "tok", id: "turn/1", chatId: "chat-1", },);
    await harnessModels({ token: "tok", },);
    await harnessSettingsGet({ token: "tok", },);
    await harnessSettingsGet({ token: "tok", refresh: true, },);
    await harnessSettingsSet({ token: "tok", body: { enabled: true, }, },);
    await harnessReports({ token: "tok", limit: "10", source: "check", dedupeKey: "k1", },);
    await harnessReportPost({
      token: "tok",
      body: { source: "check", category: "tooling_failure", tool: "bun", detail: "boom", },
    },);

    expect(calls[0],).toMatchObject({ method: "POST", url: `${BASE}/api/v1/harness/turns/turn%2F1/cancel`, },);
    expect(bodies[0],).toEqual({ chatId: "chat-1", },);
    expect(calls[1],).toMatchObject({ method: "GET", url: `${BASE}/api/v1/harness/models`, },);
    expect(calls[2],).toMatchObject({ method: "GET", url: `${BASE}/api/v1/harness/settings`, },);
    expect(calls[3],).toMatchObject({ method: "GET", url: `${BASE}/api/v1/harness/settings?refresh=1`, },);
    expect(calls[4],).toMatchObject({ method: "PUT", url: `${BASE}/api/v1/harness/settings`, },);
    expect(bodies[4],).toEqual({ enabled: true, },);
    expect(calls[5]?.url,).toBe(`${BASE}/api/v1/harness/reports?limit=10&source=check&dedupe_key=k1`,);
    expect(calls[6],).toMatchObject({ method: "POST", url: `${BASE}/api/v1/harness/reports`, },);
    expect(bodies[6],).toEqual({ source: "check", category: "tooling_failure", tool: "bun", detail: "boom", },);
  });

  it("POSTs turn cancel with only the supplied metadata fields", async () => {
    const bodies: unknown[] = [];
    const stub = Object.assign(
      async (input: FetchInput, init?: FetchInit,): Promise<Response> => {
        calls.push({ url: String(input,), method: init?.method ?? "GET", headers: new Headers(init?.headers,), },);
        bodies.push(typeof init?.body === "string" ? JSON.parse(init.body,) : undefined,);
        return Response.json({ ok: true, },);
      },
      { preconnect: fetch.preconnect, },
    );

    setHarnessFetch(stub as typeof fetch,);

    await cancelHarnessTurn({
      token: "tok",
      id: "t1",
      reason: "stop",
      source: "cli",
      detail: "ctx",
    },);

    await cancelHarnessTurn({ token: "tok", id: "t2", reason: "only", },);
    await cancelHarnessTurn({ token: "tok", id: "t3", },);

    expect(calls[0]?.url,).toBe(`${BASE}/api/v1/harness/turns/t1/cancel`,);
    expect(bodies[0],).toEqual({ reason: "stop", source: "cli", detail: "ctx", },);
    expect(bodies[1],).toEqual({ reason: "only", },);
    expect(bodies[2],).toEqual({},);
  });

  it("callText returns raw response text and sends the bearer token", async () => {
    const metrics = "# TYPE up gauge\nup 1\n";
    stubFetch(() => new Response(metrics, { status: 200, },));
    const res = await callText("/api/v1/metrics", { apiBase: BASE, token: "tok", },);
    expect(res,).toEqual({ ok: true, data: metrics, },);
    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.url,).toBe(`${BASE}/api/v1/metrics`,);
    expect(calls[0]?.method,).toBe("GET",);
    expect(calls[0]?.headers.get("Authorization",),).toBe("Bearer tok",);
  });

  it("callText surfaces JSON server errors with the request method", async () => {
    stubFetch(() => Response.json({ error: "forbidden", }, { status: 403, },));
    const res = await callText(
      "/api/v1/metrics",
      { apiBase: BASE, token: "tok", },
      "POST",
      { probe: true, },
    );

    expect(res,).toEqual({ ok: false, error: "forbidden", status: 403, },);
    expect(calls[0]?.method,).toBe("POST",);
  });

  it("callText falls back to the HTTP status for a non-JSON error body", async () => {
    stubFetch(() => new Response("nope", { status: 502, },));
    const res = await callText("/api/v1/metrics", { apiBase: BASE, token: "tok", },);
    expect(res,).toEqual({ ok: false, error: "HTTP 502", status: 502, },);
  });

  it("targets profile CRUD, ack and project routes with encoded ids", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const stub = Object.assign(
      async (input: FetchInput, init?: FetchInit,): Promise<Response> => {
        calls.push({
          url: String(input,),
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? JSON.parse(init.body,) : undefined,
        },);

        return Response.json({ ok: true, },);
      },
      { preconnect: fetch.preconnect, },
    );

    setHarnessFetch(stub as typeof fetch,);

    const addBody = { action: "add", name: "a/b", changes: { enabled: true, }, };
    await harnessProfileAdd({ token: "tok", name: "a/b", body: addBody, },);
    await harnessProfileEdit({ token: "tok", name: "a/b", body: { action: "edit", name: "a/b", }, },);
    await harnessProfileDelete({ token: "tok", name: "a/b", },);
    await harnessNonprogrammingAck({
      token: "tok",
      profile: "omp",
      use: "nonprogramming",
      acknowledged: true,
    },);

    await harnessProjects({ token: "tok", },);
    await harnessProject({ token: "tok", projectId: "p/1", },);
    await harnessProjectWorktrees({ token: "tok", projectId: "p/1", },);
    await harnessProjectWorktree({ token: "tok", projectId: "p/1", ref: "tree/a", },);
    await harnessProjectEnrol({
      token: "tok",
      projectId: "p/1",
      instanceId: "inst/1",
      caps: ["tools", "thinking",],
    },);

    await harnessProjectEnrol({ token: "tok", projectId: "p/1", instanceId: "inst-2", },);
    await harnessProjectHeartbeat({ token: "tok", projectId: "p/1", instanceId: "inst/1", },);
    await harnessProjectDelete({ token: "tok", projectId: "p/1", instanceId: "inst/1", },);
    await harnessProjectInstances({ token: "tok", projectId: "p/1", },);

    expect(calls[0],).toEqual({
      url: `${BASE}/api/v1/harness/settings/profiles`,
      method: "POST",
      body: addBody,
    },);

    expect(calls[1],).toEqual({
      url: `${BASE}/api/v1/harness/settings/profiles/a%2Fb`,
      method: "PUT",
      body: { action: "edit", name: "a/b", },
    },);

    expect(calls[2],).toEqual({
      url: `${BASE}/api/v1/harness/settings/profiles/a%2Fb`,
      method: "DELETE",
      body: undefined,
    },);

    expect(calls[3],).toEqual({
      url: `${BASE}/api/v1/harness/settings/nonprogramming-ack`,
      method: "PUT",
      body: { profile: "omp", use: "nonprogramming", acknowledged: true, },
    },);

    expect(calls[4],).toEqual({ url: `${BASE}/api/v1/projects`, method: "GET", body: undefined, },);
    expect(calls[5],).toEqual({
      url: `${BASE}/api/v1/projects/p%2F1`,
      method: "GET",
      body: undefined,
    },);

    expect(calls[6],).toEqual({
      url: `${BASE}/api/v1/projects/p%2F1/worktrees`,
      method: "GET",
      body: undefined,
    },);

    expect(calls[7],).toEqual({
      url: `${BASE}/api/v1/projects/p%2F1/worktrees/tree%2Fa`,
      method: "GET",
      body: undefined,
    },);

    expect(calls[8],).toEqual({
      url: `${BASE}/api/v1/projects/p%2F1/enrol`,
      method: "POST",
      body: { instanceId: "inst/1", caps: ["tools", "thinking",], },
    },);

    expect(calls[9],).toEqual({
      url: `${BASE}/api/v1/projects/p%2F1/enrol`,
      method: "POST",
      body: { instanceId: "inst-2", },
    },);

    expect(calls[10],).toEqual({
      url: `${BASE}/api/v1/projects/p%2F1/heartbeat`,
      method: "POST",
      body: { instanceId: "inst/1", },
    },);

    expect(calls[11],).toEqual({
      url: `${BASE}/api/v1/projects/p%2F1/enrol?instanceId=inst%2F1`,
      method: "DELETE",
      body: undefined,
    },);

    expect(calls[12],).toEqual({
      url: `${BASE}/api/v1/projects/p%2F1/instances`,
      method: "GET",
      body: undefined,
    },);
  });

  it("targets admin transcript routes with encoding and omitted optional fields", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const stub = Object.assign(
      async (input: FetchInput, init?: FetchInit,): Promise<Response> => {
        calls.push({
          url: String(input,),
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? JSON.parse(init.body,) : undefined,
        },);

        return Response.json({ ok: true, },);
      },
      { preconnect: fetch.preconnect, },
    );

    setHarnessFetch(stub as typeof fetch,);

    await harnessTranscriptSources({ token: "tok", },);
    await harnessTranscriptSessions({ token: "tok", source: "omp", limit: "5", cursor: "a/b c", },);
    await harnessTranscriptSessions({ token: "tok", source: "omp", limit: "", cursor: "", },);
    await harnessTranscriptPreview({
      token: "tok",
      source: "omp",
      locator: "/tmp/a b.jsonl",
      sessionId: "s/1",
    },);

    await harnessTranscriptPreview({
      token: "tok",
      source: "omp",
      locator: "/tmp/x",
      sessionId: "",
    },);

    await harnessTranscriptImport({
      token: "tok",
      source: "omp",
      locator: "/tmp/x",
      sessionId: "s-1",
    },);

    await harnessTranscriptImportGet({ token: "tok", id: "imp/1", },);

    expect(calls[0],).toEqual({
      url: `${BASE}/api/v1/harness/transcripts/sources`,
      method: "GET",
      body: undefined,
    },);

    expect(calls[1],).toEqual({
      url: `${BASE}/api/v1/harness/transcripts/sessions?source=omp&limit=5&cursor=a%2Fb+c`,
      method: "GET",
      body: undefined,
    },);

    expect(calls[2],).toEqual({
      url: `${BASE}/api/v1/harness/transcripts/sessions?source=omp`,
      method: "GET",
      body: undefined,
    },);

    expect(calls[3],).toEqual({
      url: `${BASE}/api/v1/harness/transcripts/preview`,
      method: "POST",
      body: { source: "omp", locator: "/tmp/a b.jsonl", sessionId: "s/1", },
    },);

    expect(calls[4],).toEqual({
      url: `${BASE}/api/v1/harness/transcripts/preview`,
      method: "POST",
      body: { source: "omp", locator: "/tmp/x", },
    },);

    expect(calls[5],).toEqual({
      url: `${BASE}/api/v1/harness/transcripts/import`,
      method: "POST",
      body: { source: "omp", locator: "/tmp/x", sessionId: "s-1", },
    },);

    expect(calls[6],).toEqual({
      url: `${BASE}/api/v1/harness/transcripts/imports/imp%2F1`,
      method: "GET",
      body: undefined,
    },);
  });

  it("propagates transcript route errors", async () => {
    stubFetch(() => Response.json({ error: "forbidden", }, { status: 403, },));
    const res = await harnessTranscriptSources({ token: "tok", },);
    expect(res,).toEqual({ ok: false, error: "forbidden", status: 403, },);
    expect(calls[0]?.headers.get("authorization",),).toBe("Bearer tok",);
  });

  it("targets the agent check report route with latest/run/worktree selectors", async () => {
    stubFetch(() => Response.json({ data: { kind: "check-report-digest", source: { runId: "run-1", }, }, },));

    const latest = await harnessCheckReport({ token: "tok", },);
    expect(latest,).toEqual({
      ok: true,
      data: { kind: "check-report-digest", source: { runId: "run-1", }, },
    },);

    await harnessCheckReport({ token: "tok", runId: "run/1", },);
    await harnessCheckReport({ token: "tok", worktreeId: "wt-1", latest: true, },);

    expect(calls.map((entry,) => entry.url),).toEqual([
      `${BASE}/api/v1/agent/check/report`,
      `${BASE}/api/v1/agent/check/report?runId=run%2F1`,
      `${BASE}/api/v1/agent/check/report?worktreeId=wt-1&latest=1`,
    ],);

    expect(calls[0]?.method,).toBe("GET",);
    expect(calls[0]?.headers.get("authorization",),).toBe("Bearer tok",);
  });
});
