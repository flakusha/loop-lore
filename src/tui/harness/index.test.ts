// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * HarnessView (pi-tui): run list + detail pane, Up/Down/Enter, empty-state
 * stats and the failure path — driven through the harness api setFetch seam.
 * Pure component.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { clampHarnessRunsLimit, TUI_DEFAULTS, TuiSection, } from "../../config/sections/tui";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { stripRows, tick, } from "../test-support";
import {
  type DiscoveredModel,
  type GradingRunRow,
  type LedgerRow,
  type PendingEscalation,
  type PendingPermission,
  type QueuedTurn,
  type SandboxFilesView,
  setFetch,
  type SettingsView,
} from "./api";
import { setTailFetch, } from "./harness-tail";
import { createHarnessView, HarnessView, } from "./index";
import { PANE_HINTS, PANE_LABELS, PANE_ORDER, } from "./panes";
import type { HarnessRunDetail, HarnessRunSummary, HarnessStats, } from "./types";

const realFetch = safeFetch;
const originalFetch = globalThis.fetch;
setTailFetch(async () => new Response("", { status: 200, },));

/**
 * Re-pin the tail seam before every test: the import-time install above only
 * covers the file's first test (each `afterEach` restores the real seam), and
 * the real seam dials `globalThis.fetch` — which hangs for good when a foreign
 * listener holds the port, wedging `refresh()` on the tail load.
 */
beforeEach(() => {
  setTailFetch(async () => new Response("", { status: 200, },));
},);

const RUN_BASE = {
  ts: "2026-01-01T00:00:00.000Z",
  durationMs: 1500,
  taskType: "other",
  model: "gpt-x",
  toolCount: 0,
  error: null,
  branch: null,
  gitSha: null,
  pid: null,
  turnId: null,
  instanceId: null,
} as const;

const RUNS: HarnessRunSummary[] = [
  { ...RUN_BASE, runId: "r-1", task: "check the gate", result: "ok", tokensIn: 10, tokensOut: 5, costUsd: 0.01, },
  {
    ...RUN_BASE,
    runId: "r-2",
    task: "failing task",
    result: "error",
    error: "boom",
    tokensIn: 1,
    tokensOut: 1,
    costUsd: 0,
  },
];

const DETAIL: HarnessRunDetail = {
  ...RUNS[0]!,
  costUsd: 0.25,
  tools: [],
  pattern: "linear",
  patternDetail: "",
  toolingGap: null,
  msg: null,
  branch: "main",
  gitSha: "abc1234",
  pid: 42,
  turnId: "turn-7",
};

const STATS: HarnessStats = {
  totals: { runs: 3, failures: 1, costUsd: 0.5, tokensIn: 100, tokensOut: 50, avgMs: 800, },
  byModel: [],
  byTaskType: [],
  byPattern: [],
  toolingGaps: [],
};

/** One parked ask, enough to make a decision observable. */
const ASK = {
  id: "ask-1",
  profile: "omp-main",
  tool: "read",
  input: { path: "notes.md", },
  cwd: "/srv/project",
  arrival: 1_700_000_000_000,
} as PendingPermission;

/** One queued harness turn, enough to make cancel observable. */
const QUEUED_TURN: QueuedTurn = {
  id: "turn-1",
  batchId: "batch-1",
  profile: "omp-main",
  prompt: "check the queue",
  chatId: "chat-1",
  actorId: "actor-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  priority: 0,
  status: "queued",
};

/** One pending escalation, enough to make a decision observable. */
const ESCALATION: PendingEscalation = {
  id: "esc-1",
  subjectId: "principal-1",
  kind: "root_change",
  targetPath: "/srv/project/notes.md",
  rationale: "write outside the sandbox",
  createdAt: "2026-01-01T00:00:00.000Z",
};

/** One discovered model, enough to make the read-only pane observable. */
const MODEL: DiscoveredModel = {
  profile: "omp-main",
  harness: "opencode",
  model: "gpt-5",
  source: "harness",
  capabilities: null,
};

/** The effective settings view, enough to make the read-only pane observable. */
const SETTINGS: SettingsView = {
  enabled: true,
  repoAccessEnabled: true,
  profiles: [{
    name: "omp-main",
    flavor: "omp",
    transport: "acp",
    usageClasses: [],
    subscriptionBacked: true,
    noteKey: "harness.tos.note.omp",
    tosGrayzoneAcknowledged: true,
    availability: { available: true, version: "omp 1.2", },
  },],
};

/** One raw ledger row, enough to make the read-only pane observable. */
const LEDGER_ROW: LedgerRow = {
  profile: "omp-main",
  dispatchesInWindow: 3,
  tokensInDay: 1234,
  quotaResetAt: Date.parse("2026-01-01T00:00:00.000Z",),
};

/** One shadow-grading row, enough to make the read-only pane observable. */
const GRADING_ROW: GradingRunRow = {
  kind: "shadow",
  status: "completed",
  rubricVersion: "v1",
  windowStart: "2026-01-01T00:00:00.000Z",
  windowEnd: "2026-01-02T00:00:00.000Z",
  startedAt: "2026-01-02T00:01:00.000Z",
  finishedAt: "2026-01-02T00:02:00.000Z",
  stats: { observations: 3, skipped: 0, groups: 1, characteristics: 2, },
};

const REPORT = {
  id: "r-1",
  ts: "2026-12-11T12:00:00Z",
  source: "exec_provider",
  category: "tool_failure",
  tool: "git",
  attempt: 1,
  max_attempts: 3,
  detail: "command failed",
  duration_ms: 120,
  profile: "omp-main",
  branch: "dev",
  git_sha: "abc123",
  instance_id: "inst-1",
  dedupe_key: "k1",
  count: 1,
  last_seen: "2026-12-11T12:00:01Z",
};

/** One project, enough to make the read-only projects pane observable. */
const PROJECT: import("./api").ProjectSummary = {
  id: "prj-1",
  identityKey: "prj_abc",
  displayName: "loop-lore",
  root: "/repo",
  commonDir: "/repo/.git",
  freshness: "live",
  probedAt: null,
  rollup: { worktrees: 0, dirty: 0, unpushedCommits: 0, locked: 0, lastActivityAt: null, },
  worktrees: [],
  remotes: [],
};

/** One sandbox row, enough to make the read-only pane observable. */
const FILES: SandboxFilesView = {
  root: "tree/harness-tui-1207/.harness/r-1",
  path: "",
  entries: [{
    name: "notes.md",
    path: "notes.md",
    type: "file",
    size: 42,
    mtimeMs: Date.parse("2026-01-01T00:00:00.000Z",),
  },],
};

function ok<T,>(data: T,): Promise<FetchResult<T>> {
  return Promise.resolve({ ok: true, data, status: 200, headers: new Headers(), },);
}

/** A fetch result resolved by the test, for deterministic refresh ordering. */
function gate<T,>(): { promise: Promise<T>; resolve: (value: T,) => void } {
  const { promise, resolve, } = Promise.withResolvers<T>();
  return { promise, resolve, };
}

/** Route every harness endpoint from the fixtures above. */
function route(
  runs: HarnessRunSummary[] = RUNS,
  asks: PendingPermission[] = [],
  turns: QueuedTurn[] = [QUEUED_TURN,],
  escalations: PendingEscalation[] = [ESCALATION,],
  models: DiscoveredModel[] = [MODEL,],
  settings: SettingsView = SETTINGS,
  ledger: LedgerRow[] = [LEDGER_ROW,],
  files: SandboxFilesView = FILES,
  reports: import("./api-types").ReportRow[] = [],
  fileCalls: string[] = [],
  runsCalls: string[] = [],
  grading: GradingRunRow[] = [GRADING_ROW,],
): void {
  setTailFetch(async () => new Response("", { status: 200, },));
  setFetch(
    <T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      if (url.includes("/api/v1/admin/grading/runs",)) {
        return ok({
          rows: grading,
          totalRows: grading.length,
          truncated: false,
          sinceIso: "2026-01-01T00:00:00.000Z",
          untilIso: "2026-01-01T00:00:00.000Z",
        } as T,);
      }

      if (url.includes("/runs?",)) {
        runsCalls.push(url,);
        return ok({ items: runs, } as T,);
      }

      if (url.includes("/queue",)) { return ok({ items: turns, } as T,); }
      if (url.includes("/permissions",)) { return ok({ items: asks, } as T,); }
      if (url.includes("/escalations",)) { return ok({ items: escalations, } as T,); }
      if (url.includes("/models",)) { return ok({ items: models, } as T,); }
      if (url.includes("/settings",)) { return ok(settings as T,); }
      if (url.includes("/ledger",)) { return ok({ items: ledger, } as T,); }
      if (url.includes("/reports",)) { return ok({ items: reports, total: reports.length, } as T,); }
      if (url.includes("/api/v1/projects",)) { return ok({ projects: [PROJECT,], } as T,); }
      if (url.includes("/files",)) {
        fileCalls.push(url,);
        return ok(files as T,);
      }

      if (url.endsWith("/stats",)) { return ok(STATS as T,); }
      if (url.includes("/runs/",)) { return ok(DETAIL as T,); }
      return ok({} as T,);
    },
  );
}

afterEach(() => {
  setFetch(realFetch,);
  setTailFetch((url, init,) => globalThis.fetch(url, init,));
  globalThis.fetch = originalFetch;
},);

function build() {
  const view = createHarnessView({ sessionToken: "tok", getViewportRows: () => 30, },);
  return view;
}

/** Fill the four canonical fields through the overlay's inline prompt. */
function submitEnqueue(view: HarnessView, values: readonly string[],): void {
  for (const value of values) {
    for (const char of value) { view.handleInput(char,); }
    view.handleInput("\r",);
  }
}

describe("HarnessView", () => {
  it("loads runs on refresh and renders list + first detail", async () => {
    route();
    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);

    const rows = stripRows(view.render(80,),).join("\n",);
    expect(rows,).toContain("Harness Runs",);
    expect(rows,).toContain("check the gate",);
    expect(rows,).toContain("Turn: turn-7",);
    expect(rows,).toContain("Cost: $0.2500",);
    expect(view.getRuns(),).toHaveLength(2,);
  });

  it("tui.harnessRunsLimit defaults to 25 and clamps into 1..200", () => {
    expect(TUI_DEFAULTS.harnessRunsLimit,).toBe(25,);
    expect(new TuiSection().harnessRunsLimit,).toBe(25,);
    expect(new TuiSection({ harnessRunsLimit: 7, },).harnessRunsLimit,).toBe(7,);
    expect(clampHarnessRunsLimit(0,),).toBe(1,);
    expect(clampHarnessRunsLimit(9999,),).toBe(200,);
    expect(clampHarnessRunsLimit(Number.NaN,),).toBe(25,);
    expect(clampHarnessRunsLimit(undefined,),).toBe(25,);
  });

  it("sends the configured runs limit (default 25) to the runs query", async () => {
    const runsCalls: string[] = [];
    route(RUNS, [], [QUEUED_TURN,], [ESCALATION,], [MODEL,], SETTINGS, [LEDGER_ROW,], FILES, [], [], runsCalls,);
    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    expect(runsCalls[0],).toContain("limit=25",);

    runsCalls.length = 0;
    const custom = createHarnessView({ sessionToken: "tok", runsLimit: 7, getViewportRows: () => 30, },);
    custom.show();
    await custom.refresh();
    await tick(2,);
    expect(runsCalls[0],).toContain("limit=7",);
  });

  it("filters runs with `/` typing mode; Esc exits and action keys work again", async () => {
    route();
    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    view.handleInput("/",);
    expect(view.isTyping(),).toBe(true,);
    expect(view.capturesInput("q",),).toBe(true,);
    expect(view.capturesInput("f",),).toBe(true,);
    for (const char of "failing") { view.handleInput(char,); }
    const filtered = stripRows(view.render(80,),).join("\n",);
    expect(filtered,).toContain("/ failing (1)",);
    expect(filtered,).toContain("failing task",);
    view.handleInput("\x1b",);
    expect(view.isTyping(),).toBe(false,);
    expect(view.capturesInput("q",),).toBe(false,);
    expect(stripRows(view.render(80,),).join("\n",),).toContain("check the gate",);
  });

  it("Up/Down move the selection; Enter reloads the detail", async () => {
    route();
    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);

    view.handleInput("\x1b[B",);
    expect(view.getCursor(),).toBe(1,);
    expect(stripRows(view.render(80,),).join("\n",),).toContain("> ✘  1.5s  failing task",);

    const before = view.render(80,).length;
    view.handleInput("\r",);
    await tick();
    expect(view.render(80,).length,).toBeGreaterThan(0,);
    expect(before,).toBeGreaterThan(0,);
  });

  it("empty run list falls back to the stats line", async () => {
    route([],);
    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);

    const rows = stripRows(view.render(80,),).join("\n",);
    expect(rows,).toContain("No harness runs recorded yet.",);
    expect(rows,).toContain("Stats",);
  });

  it("a failed load renders the error and keeps the view usable", async () => {
    setFetch(
      <T,>(_url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> =>
        Promise.resolve({
          ok: false,
          error: new Error("HTTP 500",),
          status: 500,
          headers: new Headers(),
        },),
    );

    const view = build();
    view.show();
    await view.refresh();
    await tick();

    expect(stripRows(view.render(80,),).join("\n",),).toContain("HTTP 500",);
    expect(view.getRuns(),).toEqual([],);
  });

  it("dismiss/toggle track visibility", async () => {
    route();
    const view = build();
    expect(view.dismiss(),).toBe(false,);
    view.toggle();
    expect(view.isVisible(),).toBe(true,);
    await view.refresh();
    view.toggle();
    expect(view.isVisible(),).toBe(false,);
    expect(view.dismiss(),).toBe(false,);
  });

  it("handles no keys while hidden", async () => {
    route();
    const view = build();
    await view.refresh();
    await tick();
    view.handleInput("\x1b[B",);
    expect(view.getCursor(),).toBe(0,);
  });

  it("a/d decide a pending ask only while its pane has focus", async () => {
    route(RUNS, [ASK,],);
    const posts: string[] = [];
    globalThis.fetch = (async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) => {
      posts.push(init?.method ?? "GET",);
      return new Response('{"ok":true}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    expect(view.getPending(),).toHaveLength(1,);

    // Runs list owns focus: the decision keys must not reach the queue.
    view.handleInput("a",);
    view.handleInput("d",);
    await tick();
    expect(posts,).toEqual([],);
    expect(view.getPending(),).toHaveLength(1,);

    view.handleInput("\t",);
    view.handleInput("a",);
    await tick();
    expect(posts,).toEqual(["POST",],);
  });

  it("a stale refresh cannot paint an old run list over fresh detail", async () => {
    const firstUsage = gate<FetchResult<unknown>>();
    const firstRuns = gate<FetchResult<unknown>>();
    // Hold the show()-triggered refresh at the readiness door so it is the
    // deterministic consumer of the parked usage gate below; without this a
    // sibling file's in-flight harness fetches (shared bun test process) can
    // race the load counter and park the wrong refresh forever.
    const boot = gate<unknown>();
    let usageLoads = 0;
    setFetch(
      <T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
        if (url.includes("/permissions",)) { return ok({ items: [], } as T,); }
        if (url.includes("/usage",)) {
          usageLoads++;
          return usageLoads === 1
            ? firstUsage.promise as unknown as Promise<FetchResult<T>>
            : ok(STATS as T,);
        }

        if (url.includes("/stats",)) { return ok(STATS as T,); }

        if (url.includes("/runs?",)) {
          return usageLoads === 1
            ? firstRuns.promise as unknown as Promise<FetchResult<T>>
            : ok({ items: [{ ...RUNS[0]!, runId: "fresh-1", task: "fresh run", },], } as T,);
        }

        if (url.includes("/runs/",)) {
          return ok({ ...DETAIL, runId: "fresh-1", task: "fresh run", } as T,);
        }

        return ok({} as T,);
      },
    );

    const view = createHarnessView({
      sessionToken: "tok",
      getViewportRows: () => 30,
      whenServerReady: () => boot.promise,
    },);

    view.show();
    boot.resolve(await ok({},),);
    const first = view.refresh();
    await tick(); // first refresh is parked on usage
    const second = view.refresh();
    await second;
    await tick(2,);
    expect(stripRows(view.render(80,),).join("\n",),).toContain("fresh run",);

    firstUsage.resolve(await ok(STATS,),);
    firstRuns.resolve(await ok({ items: [{ ...RUNS[0]!, runId: "stale-1", task: "stale run", },], },),);
    await first;
    await tick(2,);

    const rows = stripRows(view.render(80,),).join("\n",);
    expect(rows,).toContain("fresh run",);
    expect(rows,).not.toContain("stale run",);
  });

  it("Tab cycles to the queue; x cancels only while that pane has focus", async () => {
    route(RUNS, [ASK,], [QUEUED_TURN,],);
    const posts: string[] = [];
    globalThis.fetch = (async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) => {
      posts.push(init?.method ?? "GET",);
      return new Response('{"ok":true}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    expect(view.getQueue(),).toHaveLength(1,);

    view.handleInput("x",);
    await tick();
    expect(posts,).toEqual([],);

    view.handleInput("\t",); // pending asks own the cursor
    view.handleInput("x",);
    await tick();
    expect(posts,).toEqual([],);

    view.handleInput("\t",); // turn queue owns the cursor
    expect(stripRows(view.render(80,),).join("\n",),).toContain("Turn queue ←",);
    view.handleInput("x",);
    await tick();
    expect(posts,).toEqual(["POST",],);
  });

  it("cancel posts the highlighted turn id, not the first row", async () => {
    route(RUNS, [], [
      { ...QUEUED_TURN, id: "turn-1", prompt: "first", },
      { ...QUEUED_TURN, id: "turn-2", prompt: "second", },
    ],);

    const paths: string[] = [];
    globalThis.fetch = (async (
      input: string | URL | Request,
      _init?: RequestInit,
    ) => {
      paths.push(new URL(String(input,),).pathname,);
      return new Response('{"ok":true}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    view.handleInput("\t",);
    view.handleInput("\x1b[B",);
    view.handleInput("x",);
    await tick();

    expect(paths,).toContain("/api/v1/harness/queue/turns/turn-2/cancel",);
  });

  it("Tab reaches escalations; a/d decide only from that pane", async () => {
    route(RUNS, [ASK,], [QUEUED_TURN,], [ESCALATION,],);
    const posts: string[] = [];
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      posts.push(`${init?.method ?? "GET"} ${new URL(String(input,),).pathname}`,);
      return new Response('{"ok":true}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    expect(view.getEscalations(),).toHaveLength(1,);

    view.handleInput("\t",);
    view.handleInput("\t",);
    view.handleInput("a",);
    await tick();
    expect(posts,).toEqual([],); // the queue pane owns the cursor, not escalations

    view.handleInput("\t",);
    expect(stripRows(view.render(80,),).join("\n",),).toContain("Escalations ←",);
    view.handleInput("d",);
    await tick();

    expect(posts,).toEqual(["POST /api/v1/harness/escalations/esc-1/deny",],);
  });

  it("Tab reaches the read-only models pane; decision keys post nothing", async () => {
    route(RUNS, [ASK,], [QUEUED_TURN,], [ESCALATION,], [MODEL,],);
    const posts: string[] = [];
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      posts.push(`${init?.method ?? "GET"} ${new URL(String(input,),).pathname}`,);
      return new Response('{"ok":true}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    expect(view.getModels(),).toHaveLength(1,);

    for (let i = 0; i < 4; i++) { view.handleInput("\t",); }
    expect(stripRows(view.render(80,),).join("\n",),).toContain("Models ←",);
    view.handleInput("a",);
    view.handleInput("d",);
    view.handleInput("x",);
    await tick();

    expect(posts,).toEqual([],); // no profile, key or escalation writes from this pane
  });

  it("Tab reaches the read-only settings pane; no key posts a write", async () => {
    route(RUNS, [], [], [], [], SETTINGS,);
    const posts: string[] = [];
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      posts.push(`${init?.method ?? "GET"} ${new URL(String(input,),).pathname}`,);
      return new Response('{"ok":true}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    expect(view.getSettings(),).toEqual(SETTINGS,);

    for (let i = 0; i < 2; i++) { view.handleInput("\t",); }
    const rows = stripRows(view.render(80,),).join("\n",);
    expect(rows,).toContain("Harness settings ←",);
    expect(rows,).toContain("enabled: on  repo access: on",);
    expect(rows,).toContain("acknowledged",);
    expect(rows,).toContain("available omp 1.2",);

    for (const key of ["z", "d", "x", "e", "n", "\r",]) {
      view.handleInput(key,);
    }

    await tick();

    expect(posts,).toEqual([],);
    expect(view.getSettings(),).toEqual(SETTINGS,);
  });

  it("renders the reports pane and Tab reaches it (read-only)", async () => {
    route(RUNS, [], [], [], [], SETTINGS, [LEDGER_ROW,], FILES, [REPORT as never,],);
    const posts: string[] = [];
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      posts.push(`${init?.method ?? "GET"} ${new URL(String(input,),).pathname}`,);
      return new Response('{"ok":true}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);

    expect(view.getReports(),).toHaveLength(1,);
    for (let i = 0; i < 4; i++) { view.handleInput("\t",); }
    const rows = stripRows(view.render(80,),).join("\n",);
    expect(rows,).toContain("Reports ←",);
    expect(rows,).toContain("exec_provider/tool_failure",);
    expect(rows,).toContain("git",);

    for (const key of ["a", "d", "x", "e", "n", "\r",]) {
      view.handleInput(key,);
    }

    await tick();
    expect(posts,).toEqual([],);
  });

  it("Tab reaches the raw ledger pane; no key posts a write", async () => {
    route(RUNS, [], [], [], [], SETTINGS, [LEDGER_ROW,],);
    const posts: string[] = [];
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      posts.push(`${init?.method ?? "GET"} ${new URL(String(input,),).pathname}`,);
      return new Response('{"ok":true}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    expect(view.getLedger(),).toEqual([LEDGER_ROW,],);

    for (let i = 0; i < 3; i++) { view.handleInput("\t",); }
    const rows = stripRows(view.render(80,),).join("\n",);
    expect(rows,).toContain("Ledger ←",);
    expect(rows,).toContain("3 disp  1234 tok  reset 2026-01-01T00:00:00.000Z",);

    for (const key of ["a", "d", "x", "e", "n", "\r",]) {
      view.handleInput(key,);
    }

    await tick();

    expect(posts,).toEqual([],);
    expect(view.getLedger(),).toEqual([LEDGER_ROW,],);
  });

  it("Tab reaches the read-only grading pane; no key posts a write", async () => {
    route(RUNS, [], [], [], [], SETTINGS, [LEDGER_ROW,], FILES, [], [], [], [GRADING_ROW,],);
    const posts: string[] = [];
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      posts.push(`${init?.method ?? "GET"} ${new URL(String(input,),).pathname}`,);
      return new Response('{"ok":true}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    expect(view.getGrading(),).toEqual([GRADING_ROW,],);

    for (let i = 0; i < 4; i++) { view.handleInput("\t",); }
    const rows = stripRows(view.render(80,),).join("\n",);
    expect(rows,).toContain("Grading ←",);
    expect(rows,).toContain("completed 1/1  observations 3",);
    expect(rows,).toContain("rubric v1  obs 3  chars 2",);

    for (const key of ["a", "d", "x", "e", "n", "\r",]) {
      view.handleInput(key,);
    }

    await tick();
    expect(posts,).toEqual([],);
    expect(view.getGrading(),).toEqual([GRADING_ROW,],);
  });

  it("f opens the highlighted run's sandbox on demand; no auto-load or posts", async () => {
    const fileCalls: string[] = [];
    route(RUNS, [], [], [], [], SETTINGS, [LEDGER_ROW,], FILES, [], fileCalls,);
    const posts: string[] = [];
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      posts.push(`${init?.method ?? "GET"} ${new URL(String(input,),).pathname}`,);
      return new Response('{"ok":true}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    expect(fileCalls,).toEqual([],);

    view.handleInput("f",);
    await tick(2,);
    expect(fileCalls,).toHaveLength(1,);
    const url = new URL(fileCalls[0]!,);
    expect(url.pathname,).toBe("/api/v1/harness/runs/r-1/files",);
    expect(url.searchParams.get("path",),).toBe("",);

    const rows = stripRows(view.render(80,),).join("\n",);
    expect(rows,).toContain("Sandbox files ←",);
    expect(rows,).toContain("notes.md",);

    for (const key of ["a", "d", "x", "n", "\r",]) {
      view.handleInput(key,);
    }

    await tick();
    expect(posts,).toEqual([],);

    view.handleInput("\t",);
    expect(stripRows(view.render(80,),).join("\n",),).toContain("Projects ←",);
  });

  it("f in another pane never opens the sandbox or changes focus", async () => {
    const fileCalls: string[] = [];
    route(RUNS, [ASK,], undefined, undefined, undefined, SETTINGS, [LEDGER_ROW,], FILES, [], fileCalls,);
    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);

    for (
      const label of [
        "Pending requests",
        "Turn queue",
        "Escalations",
        "Models",
        "Harness settings",
        "Ledger",
      ]
    ) {
      view.handleInput("\t",);
      const before = stripRows(view.render(80,),).join("\n",);
      expect(before,).toContain(`${label} ←`,);

      view.handleInput("f",);
      await tick(2,);
      expect(fileCalls,).toEqual([],);
      expect(stripRows(view.render(80,),).join("\n",),).toContain(`${label} ←`,);
    }
  });

  it("n opens the inline prompt and posts the canonical enqueue body", async () => {
    route(RUNS, [], [], [], [],);
    const posts: { path: string; body: unknown }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
      posts.push({
        path: new URL(String(input,),).pathname,
        body: JSON.parse(String(init?.body ?? "{}",),),
      },);

      return new Response('{"batchId":"b-2","turnIds":["t-2"]}', {
        status: 200,
        headers: { "Content-Type": "application/json", },
      },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    view.handleInput("\t",);
    view.handleInput("n",);
    expect(view.isEnqueuePromptOpen(),).toBe(true,);
    expect(stripRows(view.render(80,),).join("\n",),).toContain("profile (required):",);

    submitEnqueue(view, ["omp-main", "chat-9", "actor-9", "do the thing", "", "", "", "", "", "", "",],);
    await tick(2,);

    expect(posts,).toEqual([{
      path: "/api/v1/harness/queue",
      body: {
        turns: [{ profile: "omp-main", prompt: "do the thing", chatId: "chat-9", actorId: "actor-9", },],
      },
    },],);

    expect(view.isEnqueuePromptOpen(),).toBe(false,);
  });

  it("keeps the server's enqueue refusal as a message", async () => {
    route(RUNS, [], [], [], [],);
    const posts: string[] = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit,) => {
      posts.push(init?.method ?? "GET",);
      return new Response('{"error":"queue full"}', {
        status: 409,
        headers: { "Content-Type": "application/json", },
      },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    view.handleInput("\t",);
    view.handleInput("n",);
    submitEnqueue(view, ["omp-main", "chat-9", "actor-9", "no room", "", "", "", "", "", "", "",],);
    await tick(2,);

    expect(posts,).toEqual(["POST",],);
    expect(stripRows(view.render(80,),).join("\n",),).toContain("Enqueue failed: queue full",);
  });

  it("does not open a second enqueue form while a POST is in flight", async () => {
    route(RUNS, [], [], [], [],);
    const { promise: inFlight, resolve: started, } = Promise.withResolvers<void>();
    const { promise: gate, resolve: release, } = Promise.withResolvers<void>();
    let posts = 0;
    globalThis.fetch = (async (_input: string | URL | Request, _init?: RequestInit,) => {
      posts++;
      started();
      await gate;
      return new Response('{"batchId":"b-3","turnIds":[]}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    view.handleInput("\t",);
    view.handleInput("n",);
    submitEnqueue(view, ["omp-main", "chat-9", "actor-9", "first", "", "", "", "", "", "", "",],);
    await inFlight;

    view.handleInput("n",);
    expect(view.isEnqueuePromptOpen(),).toBe(false,);
    expect(posts,).toBe(1,);
    release();
    await tick(2,);
    expect(posts,).toBe(1,);
  });

  it("includes optional enqueue fields and omits empty ones", async () => {
    route(RUNS, [], [], [], [],);
    const posts: { path: string; body: unknown }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
      posts.push({
        path: new URL(String(input,),).pathname,
        body: JSON.parse(String(init?.body ?? "{}",),),
      },);

      return new Response('{"batchId":"b-3","turnIds":["t-3"]}', {
        status: 200,
        headers: { "Content-Type": "application/json", },
      },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    view.handleInput("\t",);
    view.handleInput("n",);
    submitEnqueue(view, [
      "omp-main",
      "chat-9",
      "actor-9",
      "do the thing",
      "gpt-5",
      "high",
      "7",
      "wt-1",
      "key-1",
      "2026-12-05T10:00:00Z",
      "batch-1",
    ],);

    await tick(2,);

    expect(posts,).toEqual([{
      path: "/api/v1/harness/queue",
      body: {
        turns: [{
          profile: "omp-main",
          prompt: "do the thing",
          chatId: "chat-9",
          actorId: "actor-9",
          model: "gpt-5",
          effort: "high",
          priority: 7,
          worktreeRef: "wt-1",
          turnKey: "key-1",
          deadline: "2026-12-05T10:00:00.000Z",
        },],
        batchId: "batch-1",
      },
    },],);

    expect(view.isEnqueuePromptOpen(),).toBe(false,);
  });

  it("rejects invalid effort and re-asks the same field", async () => {
    route(RUNS, [], [], [], [],);
    const posts: unknown[] = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit,) => {
      posts.push(init?.method ?? "GET",);
      return new Response('{"batchId":"b-4","turnIds":["t-4"]}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    view.handleInput("\t",);
    view.handleInput("n",);
    submitEnqueue(view, ["omp-main", "chat-9", "actor-9", "do the thing", "gpt-5",],);
    for (const ch of "ultra") { view.handleInput(ch,); }
    view.handleInput("\r",);
    await tick(2,);

    expect(posts,).toEqual([],);
    expect(view.isEnqueuePromptOpen(),).toBe(true,);
    const rows = stripRows(view.render(80,),).join("\n",);
    expect(rows,).toContain("effort must be one of: low, medium, high",);
    expect(rows,).toContain("effort (optional: low|medium|high):",);

    // recover with a valid value, then finish remaining optional fields
    for (const ch of "low") { view.handleInput(ch,); }
    view.handleInput("\r",);
    submitEnqueue(view, ["", "", "", "", "",],);
    await tick(2,);

    expect(posts,).toEqual(["POST",],);
    expect(view.isEnqueuePromptOpen(),).toBe(false,);
  });

  it("rejects invalid priority and re-asks the same field", async () => {
    route(RUNS, [], [], [], [],);
    const posts: unknown[] = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit,) => {
      posts.push(init?.method ?? "GET",);
      return new Response('{"batchId":"b-5","turnIds":["t-5"]}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    view.handleInput("\t",);
    view.handleInput("n",);
    submitEnqueue(view, ["omp-main", "chat-9", "actor-9", "do the thing", "", "high",],);
    for (const ch of "nope") { view.handleInput(ch,); }
    view.handleInput("\r",);
    await tick(2,);

    expect(posts,).toEqual([],);
    expect(view.isEnqueuePromptOpen(),).toBe(true,);
    const rows = stripRows(view.render(80,),).join("\n",);
    expect(rows,).toContain("priority must be a safe integer",);
    expect(rows,).toContain("priority (optional: integer):",);

    for (const ch of "3") { view.handleInput(ch,); }
    view.handleInput("\r",);
    submitEnqueue(view, ["", "", "", "",],);
    await tick(2,);

    expect(posts,).toEqual(["POST",],);
  });

  it("rejects invalid deadline and re-asks the same field", async () => {
    route(RUNS, [], [], [], [],);
    const posts: unknown[] = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit,) => {
      posts.push(init?.method ?? "GET",);
      return new Response('{"batchId":"b-6","turnIds":["t-6"]}', { status: 200, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);
    view.handleInput("\t",);
    view.handleInput("n",);
    submitEnqueue(view, ["omp-main", "chat-9", "actor-9", "do the thing", "", "", "", "", "key-1",],);
    for (const ch of "not-a-date") { view.handleInput(ch,); }
    view.handleInput("\r",);
    await tick(2,);

    expect(posts,).toEqual([],);
    expect(view.isEnqueuePromptOpen(),).toBe(true,);
    const rows = stripRows(view.render(80,),).join("\n",);
    expect(rows,).toContain("deadline must be an ISO date-time",);
    expect(rows,).toContain("deadline (optional: ISO date-time):",);

    for (const ch of "2026-12-05T10:00:00Z") { view.handleInput(ch,); }
    view.handleInput("\r",);
    submitEnqueue(view, ["",],);
    await tick(2,);

    expect(posts,).toEqual(["POST",],);
    expect(view.isEnqueuePromptOpen(),).toBe(false,);
  });

  it("the class is constructible directly; the factory is a thin default-setter", () => {
    const direct = new HarnessView({ getViewportRows: () => 12, },);
    expect(direct.isVisible(),).toBe(false,);
    expect(stripRows(direct.render(40,),).join("\n",),).toContain("No harness runs recorded yet.",);
  });

  it("waits for the local-server gate and shows a bounded starting row", async () => {
    const gate = Promise.withResolvers<void>();
    let fetches = 0;
    setFetch(
      <T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
        fetches += 1;
        if (url.includes("/runs?",)) { return ok({ items: RUNS, } as T,); }
        if (url.includes("/permissions",)) { return ok({ items: [], } as T,); }
        if (url.endsWith("/stats",)) { return ok(STATS as T,); }
        if (url.includes("/runs/",)) { return ok(DETAIL as T,); }
        return ok({} as T,);
      },
    );

    const view = createHarnessView({
      sessionToken: "tok",
      getViewportRows: () => 30,
      whenServerReady: () => gate.promise,
    },);

    view.show();
    const refreshing = view.refresh();
    await Promise.resolve();
    expect(fetches,).toBe(0,);
    expect(stripRows(view.render(80,),).join("\n",),).toContain("starting local server",);

    gate.resolve();
    await refreshing;
    expect(fetches,).toBeGreaterThan(0,);
    expect(view.getRuns(),).toHaveLength(2,);
  });

  it("saves safe settings (enabled + ack only) from the settings pane", async () => {
    route();
    const puts: { url: string; method: string; body: unknown }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === "string" ? JSON.parse(init.body,) : undefined;
      puts.push({ url, method: init?.method ?? "GET", body, },);
      return new Response(JSON.stringify({ ...SETTINGS, enabled: false, },), { status: 200, },);
    }) as unknown as typeof fetch;

    // Only this view's settings traffic counts: sibling files can leak stray
    // fetches into the shared-process stub while this test is parked.
    const settingPuts = (): typeof puts => puts.filter((p,) => p.url.includes("/api/v1/harness/settings",));

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);

    // runs -> queue -> escalations -> models -> settings
    for (let i = 0; i < 4; i++) { view.handleInput("\t",); }
    view.handleInput("e",);
    view.handleInput(" ",);
    view.handleInput("s",);
    await tick(2,);
    expect(settingPuts(),).toHaveLength(0,);
    expect(stripRows(view.render(80,),).join("\n",),).toContain("y: confirm",);

    view.handleInput("n",);
    await tick(2,);
    expect(settingPuts(),).toHaveLength(0,);

    view.handleInput("s",);
    view.handleInput("y",);
    await tick(2,);

    expect(settingPuts(),).toHaveLength(1,);
    expect(settingPuts()[0]?.method,).toBe("PUT",);
    expect(settingPuts()[0]?.url,).toContain("/api/v1/harness/settings",);
    expect(settingPuts()[0]?.body,).toEqual({
      enabled: false,
      acknowledgements: { "omp-main": false, },
    },);

    expect(Object.keys((settingPuts()[0]?.body ?? {}) as Record<string, unknown>,),).toEqual([
      "enabled",
      "acknowledgements",
    ],);

    expect(view.getSettings()?.enabled,).toBe(false,);
  });

  it("shows a save error when settings save fails", async () => {
    route();
    globalThis.fetch = (async () => {
      return new Response(JSON.stringify({ error: "nope", },), { status: 500, },);
    }) as unknown as typeof fetch;

    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);

    for (let i = 0; i < 4; i++) { view.handleInput("\t",); }
    view.handleInput("e",);
    view.handleInput("s",);
    view.handleInput("y",);
    await tick(2,);

    const rows = stripRows(view.render(80,),).join("\n",).toLowerCase();
    expect(rows,).toContain("nope",);
  });

  it("a populated multi-pane state never overflows the frame and always renders focus", async () => {
    route(RUNS, [ASK,], [QUEUED_TURN,], [ESCALATION,], [MODEL,], SETTINGS, [LEDGER_ROW,], FILES, [REPORT as never,],);
    const viewport = 20;
    const view = createHarnessView({ sessionToken: "tok", getViewportRows: () => viewport, },);
    view.show();
    await view.refresh();
    await tick(2,);

    // Open the sandbox files pane so every pane in the cycle has content.
    view.handleInput("f",);
    await tick(2,);

    const focused: string[] = [];
    for (let i = 0; i < 11; i++) {
      const rendered = view.render(80,);
      expect(rendered.length,).toBeLessThanOrEqual(viewport,);
      const stripped = stripRows(rendered,);
      const rows = stripped.join("\n",);
      const label = rows.match(
        /(Runs|Pending requests|Turn queue|Escalations|Models|Harness settings|Ledger|Reports|Grading|Sandbox files|Projects) ←/,
      );

      expect(label,).not.toBeNull();
      expect(stripped[1],).toContain(label![1]!,);
      const pane = PANE_ORDER.find((candidate,) => PANE_LABELS[candidate] === label![1]);
      expect(pane,).toBeDefined();
      // The 80-col header clips long hints; pin the full hint at a width that fits.
      expect(stripRows(view.render(160,),).join("\n",),).toContain(PANE_HINTS[pane!],);
      focused.push(label![1]!,);
      view.handleInput("\t",);
    }

    expect(focused,).toEqual([
      PANE_LABELS.files,
      PANE_LABELS.projects,
      ...PANE_ORDER
        .filter((pane,) => pane !== "files" && pane !== "tail" && pane !== "projects")
        .map((pane,) => PANE_LABELS[pane]),
    ],);
  });

  it("Tab skips empty panes and keeps the queue reachable", async () => {
    route(RUNS, [], [], [], [], SETTINGS, [LEDGER_ROW,],);
    const view = build();
    view.show();
    await view.refresh();
    await tick(2,);

    view.handleInput("\t",);
    let stripped = stripRows(view.render(80,),);
    let rows = stripped.join("\n",);
    expect(stripped[1],).toContain("Turn queue",);
    expect(rows,).toContain("[n] enqueue a turn",);

    view.handleInput("\t",);
    rows = stripRows(view.render(80,),).join("\n",);
    expect(rows,).toContain("Harness settings ←",);
  });
});
