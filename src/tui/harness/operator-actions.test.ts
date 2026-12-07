// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * HarnessView operator panes: Tab focus, escalation decisions, queue cancel,
 * settings ack/toggle and the run-files pane. Resource contract (parallel-safe):
 * each test owns its fetch stubs and restores both seams in `afterEach`; no
 * ports, no subprocess, no shared mutable state.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { tick, } from "../test-support";
import { setFetch, } from "./api";
import { createHarnessView, } from "./index";
import type { HarnessRunDetail, HarnessRunSummary, HarnessStats, } from "./types";

const originalFetch = globalThis.fetch;

afterEach(() => {
  setFetch(safeFetch,);
  globalThis.fetch = originalFetch;
},);

const RUN_BASE = {
  ts: "2026-01-01T00:00:00.000Z",
  durationMs: 1500,
  taskType: "other" as const,
  model: "gpt-x",
  toolCount: 0,
  error: null,
  branch: null,
  gitSha: null,
  pid: null,
  turnId: null,
  instanceId: null,
};

const RUN: HarnessRunSummary = {
  ...RUN_BASE,
  runId: "run-1",
  task: "check the gate",
  result: "ok",
  tokensIn: 10,
  tokensOut: 5,
  costUsd: 0.01,
};

const DETAIL: HarnessRunDetail = {
  ...RUN,
  tools: [],
  pattern: "linear",
  patternDetail: "",
  toolingGap: null,
  msg: null,
};

const STATS: HarnessStats = {
  totals: { runs: 1, failures: 0, costUsd: 0.01, tokensIn: 10, tokensOut: 5, avgMs: 1500, },
  byModel: [],
  byTaskType: [],
  byPattern: [],
  toolingGaps: [],
};

const ESCALATION = {
  id: "esc-1",
  subjectId: "actor-1",
  kind: "root_change",
  targetPath: "/srv/project",
  rationale: "needs a root edit",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const TURN = {
  id: "turn-1",
  batchId: "batch-1",
  profile: "omp-main",
  prompt: "SUPER_SECRET_PROMPT",
  chatId: "chat-1",
  actorId: "actor-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  status: "queued" as const,
};

const PROFILE = {
  name: "p1",
  flavor: "omp",
  transport: "acp" as const,
  usageClasses: ["subscription-backed",],
  subscriptionBacked: true,
  noteKey: "harness.tos.note.omp",
  tosGrayzoneAcknowledged: false,
  availability: { available: true, },
};

const FILES = {
  root: "tree/main/.harness",
  path: "",
  entries: [{
    name: "notes.txt",
    path: "notes.txt",
    type: "file" as const,
    size: 12,
    mtimeMs: 1_700_000_000_000,
  },],
};

interface Write {
  path: string;
  method: string;
  body: unknown;
}

/** Route every read through the seam; writes use the raw fetch below. */
function route(overrides: {
  escalations?: unknown[];
  turns?: unknown[];
  settings?: unknown;
  files?: unknown;
  filesFailure?: string;
  queueFailure?: number;
} = {},): { reads: string[] } {
  const reads: string[] = [];
  setFetch(
    <T,>(url: string, _opts?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      const parsed = new URL(url,);
      const path = parsed.pathname;
      reads.push(path,);
      const ok = <U,>(data: U,) =>
        Promise.resolve({ ok: true, data, status: 200, headers: new Headers(), } as FetchResult<U>,);

      if (path.endsWith("/permissions",)) { return ok({ items: [], } as T,); }
      if (path.endsWith("/escalations",)) { return ok({ items: overrides.escalations ?? [], } as T,); }
      if (path.endsWith("/queue",)) {
        return overrides.queueFailure === 403
          ? Promise.resolve({
            ok: false,
            error: new Error("Forbidden",),
            status: 403,
            headers: new Headers(),
          } as FetchResult<T>,)
          : ok(
            { items: overrides.turns ?? [], occupancy: { shared: { inUse: 0, ceiling: null, }, byProfile: [], }, } as T,
          );
      }

      if (path.endsWith("/settings",)) {
        return ok((overrides.settings ?? { enabled: false, profiles: [PROFILE,], }) as T,);
      }

      if (path.includes("/usage",)) { return ok({ items: [], } as T,); }

      if (path.includes("/files",)) {
        return overrides.filesFailure === undefined
          ? ok((overrides.files ?? FILES) as T,)
          : Promise.resolve({
            ok: false,
            error: new Error(overrides.filesFailure,),
            status: 404,
            headers: new Headers(),
          } as FetchResult<T>,);
      }

      if (path.endsWith("/harness/runs",)) { return ok({ items: [RUN,], } as T,); }
      if (path.includes("/runs/",)) { return ok(DETAIL as T,); }
      if (path.endsWith("/stats",)) { return ok(STATS as T,); }
      return ok({} as T,);
    },
  );

  return { reads, };
}

/** Record writes and answer from the supplied body (or status/error body). */
function writes(response: unknown = { ok: true, }, status = 200,): Write[] {
  const calls: Write[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
    calls.push({
      path: new URL(String(input,),).pathname,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body,) : undefined,
    },);

    return new Response(JSON.stringify(response,), { status, },);
  }) as unknown as typeof fetch;

  return calls;
}

/** Open the view and settle the refresh chain. */
async function open(view: ReturnType<typeof createHarnessView>,): Promise<void> {
  view.show();
  await view.refresh();
  await tick(3,);
}

/** Move the focus cursor by n Tab presses. */
function tab(view: ReturnType<typeof createHarnessView>, n: number,): void {
  for (let i = 0; i < n; i++) { view.handleInput("\t",); }
}

function rows(view: ReturnType<typeof createHarnessView>,): string {
  return view.render(80,).join("\n",);
}

describe("HarnessView operator panes", () => {
  it("Tab cycles the panes and escalation keys act only on the focused pane", async () => {
    route({ escalations: [ESCALATION,], },);
    const calls = writes();
    const view = createHarnessView({ sessionToken: "tok", },);
    await open(view,);

    expect(view.getPane(),).toBe("runs",);
    view.handleInput("a",);
    await tick();
    expect(calls,).toEqual([],);

    tab(view, 2,);
    expect(view.getPane(),).toBe("escalations",);
    expect(rows(view,),).toContain("Escalations",);
    view.handleInput("a",);
    await tick(3,);

    expect(calls[0]?.path,).toBe("/api/v1/harness/escalations/esc-1/approve",);
    expect(calls[0]?.method,).toBe("POST",);

    tab(view, 3,);
    expect(view.getPane(),).toBe("runs",);
  });

  it("deny posts the escalation's deny endpoint and shows the server refusal", async () => {
    route({ escalations: [ESCALATION,], },);
    const calls = writes({ error: "request already resolved", }, 409,);
    const view = createHarnessView({ sessionToken: "tok", },);
    await open(view,);
    tab(view, 2,);

    view.handleInput("d",);
    await tick(3,);

    expect(calls[0]?.path,).toBe("/api/v1/harness/escalations/esc-1/deny",);
    expect(rows(view,),).toContain("request already resolved",);
  });

  it("cancel posts only for a queued turn", async () => {
    route({ turns: [TURN,], },);
    const calls = writes();
    const view = createHarnessView({ sessionToken: "tok", },);
    await open(view,);
    tab(view, 3,);
    expect(view.getPane(),).toBe("queue",);
    expect(view.getTurnQueue(),).toHaveLength(1,);

    view.handleInput("x",);
    await tick(3,);

    expect(calls[0]?.path,).toBe("/api/v1/harness/queue/turns/turn-1/cancel",);
    expect(rows(view,),).not.toContain("SUPER_SECRET_PROMPT",);
  });

  it("refuses to cancel a running turn without posting", async () => {
    route({ turns: [{ ...TURN, status: "running", startedAt: "2026-01-01T00:00:00.000Z", },], },);
    const calls = writes();
    const view = createHarnessView({ sessionToken: "tok", },);
    await open(view,);
    tab(view, 3,);

    view.handleInput("x",);
    await tick(2,);

    expect(calls,).toEqual([],);
    expect(rows(view,),).toContain("only queued turns can be cancelled",);
  });

  it("renders an admin refusal from the queue without emptying the overlay", async () => {
    route({ queueFailure: 403, },);
    const view = createHarnessView({ sessionToken: "tok", },);
    await open(view,);
    tab(view, 3,);

    expect(rows(view,),).toContain("admin only",);
    expect(rows(view,),).toContain("check the gate",);
  });

  it("toggles a ToS ack and only then allows the master switch", async () => {
    let currentSettings: { enabled: boolean; profiles: typeof PROFILE[]; repoAccessEnabled: boolean } = {
      enabled: false,
      profiles: [PROFILE,],
      repoAccessEnabled: false,
    };

    route({ settings: currentSettings, },);
    const calls: Write[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
      const path = new URL(String(input,),).pathname;
      const body = (typeof init?.body === "string" ? JSON.parse(init.body,) : {}) as {
        enabled?: boolean;
        acknowledgements?: Record<string, boolean>;
      };

      calls.push({ path, method: init?.method ?? "GET", body, },);
      if (body.acknowledgements) {
        currentSettings = {
          ...currentSettings,
          profiles: currentSettings.profiles.map((p,) => ({
            ...p,
            tosGrayzoneAcknowledged: body.acknowledgements![p.name] ?? p.tosGrayzoneAcknowledged,
          })),
        };
      }

      if (body.enabled !== undefined) { currentSettings = { ...currentSettings, enabled: body.enabled, }; }
      return new Response(JSON.stringify(currentSettings,), { status: 200, },);
    }) as unknown as typeof fetch;

    const view = createHarnessView({ sessionToken: "tok", },);
    await open(view,);
    tab(view, 4,);
    expect(view.getPane(),).toBe("settings",);

    view.handleInput("s",);
    await tick(2,);
    expect(calls,).toEqual([],);
    expect(rows(view,),).toContain("acknowledge pending provider ToS first",);

    view.handleInput("t",);
    await tick(3,);
    expect(calls[0]?.path,).toBe("/api/v1/harness/settings",);
    expect(calls[0]?.method,).toBe("PUT",);
    expect(calls[0]?.body,).toEqual({ acknowledgements: { p1: true, }, },);

    view.handleInput("s",);
    await tick(3,);
    expect(calls[1]?.body,).toEqual({ enabled: true, },);
  });

  it("shows a run's sandbox names and never echoes the turn prompt", async () => {
    route();
    const view = createHarnessView({ sessionToken: "tok", },);
    await open(view,);

    view.handleInput("f",);
    await tick(3,);

    const text = rows(view,);
    expect(text,).toContain("Run files",);
    expect(text,).toContain("notes.txt",);
    expect(text,).not.toContain("SUPER_SECRET_PROMPT",);
  });

  it("shows an actionable error when the sandbox cannot be listed", async () => {
    route({ filesFailure: "Sandbox listing refused (no-run)", },);
    const view = createHarnessView({ sessionToken: "tok", },);
    await open(view,);

    view.handleInput("f",);
    await tick(3,);

    expect(rows(view,),).toContain("Files unavailable",);
    expect(rows(view,),).toContain("Sandbox listing refused (no-run)",);
  });
});
