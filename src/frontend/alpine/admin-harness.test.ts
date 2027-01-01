// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness admin tab - component state: loading, 403, empty state, detail fetch.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { adminHarness, renderHarnessGradingPanel, } from "./admin-harness";
import { buildStatCards, EMPTY_STATS, } from "./admin-harness-rows";
import { harnessUsage, } from "./admin-harness-usage";

import type { ApiFetchMock, } from "../tests/test-types";
import { RUN, STATS, } from "./admin-harness-fixtures";

const globalState = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  showToast?: (type: string, message: string,) => void;
};

const originalFetch = globalState.apiFetch;
const originalToast = globalState.showToast;
const localeHost = globalThis as unknown as { __localeStrings?: unknown };
const originalLocale = localeHost.__localeStrings;
let calls: string[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let toasts: { type: string; message: string }[] = [];

// `t()` resolves against the server-injected catalog; seed it from the real
// en.json so a 403 renders a translated sentence rather than the raw key.
const EN = JSON.parse(
  readFileSync(join(import.meta.dir, "../../public/locales/en.json",), "utf8",),
) as Record<string, unknown>;

beforeEach(() => {
  calls = [];
  toasts = [];
  localeHost.__localeStrings = EN;
  handler = async () => Response.json({},);
  globalState.apiFetch = (url,) => {
    calls.push(url,);
    return handler(url,);
  };

  globalState.showToast = (type, message,) => {
    toasts.push({ type, message, },);
  };
},);

afterEach(() => {
  globalState.apiFetch = originalFetch;
  globalState.showToast = originalToast;
  localeHost.__localeStrings = originalLocale;
},);

/** The discovered-models response the fake endpoint serves. */
function modelsResponse(opts: { models?: unknown; modelsStatus?: number },): Promise<Response> {
  if (opts.modelsStatus) {
    return Promise.reject(Object.assign(new Error(`HTTP ${opts.modelsStatus}`,), { status: opts.modelsStatus, },),);
  }

  return Promise.resolve(Response.json(opts.models ?? { items: [], },),);
}

/** Route the harness endpoints; unknown URLs 404. */
function route(opts: {
  runs?: unknown;
  runsStatus?: number;
  rejectRuns?: boolean;
  stats?: unknown;
  statsStatus?: number;
  rejectStats?: boolean;
  models?: unknown;
  modelsStatus?: number;
  detail?: unknown;
  detailStatus?: number;
  grading?: unknown;
},): void {
  handler = async (url,) => {
    if (url.startsWith("/api/v1/harness/runs/",)) {
      if (opts.detailStatus) {
        throw Object.assign(new Error("detail request failed",), { status: opts.detailStatus, },);
      }

      return Response.json(
        opts.detail ??
          { ...RUN, tools: ["read", "edit",], pattern: "p1", patternDetail: "d", toolingGap: "", msg: "done", },
      );
    }

    if (url.startsWith("/api/v1/harness/runs",)) {
      if (opts.rejectRuns) { throw new Error("offline",); }
      if (opts.runsStatus) {
        return Promise.reject(Object.assign(new Error(`HTTP ${opts.runsStatus}`,), { status: opts.runsStatus, },),);
      }

      return Response.json(opts.runs ?? { items: [RUN,], },);
    }

    if (url.startsWith("/api/v1/harness/stats",)) {
      if (opts.rejectStats) { throw new Error("offline",); }
      if (opts.statsStatus) {
        return Promise.reject(Object.assign(new Error(`HTTP ${opts.statsStatus}`,), { status: opts.statsStatus, },),);
      }

      return Response.json(opts.stats ?? STATS,);
    }

    if (url.startsWith("/api/v1/harness/models",)) { return modelsResponse(opts,); }

    if (url.startsWith("/api/v1/admin/grading/runs",)) {
      return Response.json(opts.grading ?? { rows: [], truncated: false, },);
    }

    if (url.startsWith("/api/v1/harness/usage",)) {
      return Response.json({
        items: [{
          profile: "p",
          dispatchesInWindow: 2,
          tokensInDay: 10,
          quotaResetAt: null,
          quotaSurface: "none",
          breakerOpen: true,
          breakerTrips: 1,
          breakerCooldownRemainingMs: 500,
        },],
      },);
    }

    if (url.startsWith("/api/v1/harness/reports",)) {
      return Response.json({
        items: [{
          id: "rep-1",
          ts: "2026-01-01T00:00:00.000Z",
          source: "check",
          category: "test",
          tool: "bun",
          attempt: 1,
          max_attempts: 2,
          detail: "boom",
          duration_ms: 3,
          profile: null,
          branch: null,
          git_sha: null,
          instance_id: "inst",
          dedupe_key: null,
          count: 1,
          last_seen: null,
        },],
        total: 1,
      },);
    }

    return Promise.reject(Object.assign(new Error("HTTP 404",), { status: 404, body: {}, },),);
  };
}

/** Fresh copy of the component state, so tests do not share mutations. */
function freshState() {
  return { ...adminHarness, };
}

describe("adminHarness.loadHarness", () => {
  test("fills cards, run rows, model rollup, gaps and settings from the harness endpoints", async () => {
    route({},);
    const state = freshState();
    await state.loadHarness();

    expect(state.loadingHarness,).toBe(false,);
    expect(state.harnessError,).toBe("",);
    expect(state.harnessStatCards,).toHaveLength(6,);
    expect(state.harnessRunRows,).toHaveLength(1,);
    expect(state.harnessRunRows[0]?.runId,).toBe("run-1",);
    expect(state.harnessModelRows,).toHaveLength(2,);
    expect(state.harnessGapRows,).toEqual([{ toolingGap: "no-web-search", count: 4, },],);
    expect(state.harnessRunsEmpty(),).toBe(false,);
    expect(state.harnessUsageRows[0]?.breakerOpen,).toBe(true,);
    expect(state.harnessReportRows,).toHaveLength(1,);
    expect(calls.sort(),).toEqual([
      "/api/v1/admin/grading/runs?limit=50",
      "/api/v1/harness/escalations",
      "/api/v1/harness/metrics",
      "/api/v1/harness/models",
      "/api/v1/harness/permissions",
      "/api/v1/harness/reports?limit=50&offset=0",
      "/api/v1/harness/runs?limit=50",
      "/api/v1/harness/settings",
      "/api/v1/harness/stats",
      "/api/v1/harness/usage",
      "/api/v1/projects",
    ],);
  });

  test("passes taskType + result + exact model/profile as query params and clears them on reset", async () => {
    route({},);
    const state = freshState();
    state.harnessTaskType = "harnessCode";
    state.harnessResult = "error";
    state.harnessModelFilter = "gpt-5";
    state.harnessProfileFilter = "omp/main";
    await state.loadHarness();
    expect(calls[0],).toBe(
      "/api/v1/harness/runs?limit=50&taskType=harnessCode&result=error&model=gpt-5&profile=omp%2Fmain",
    );

    calls = [];
    state.clearHarnessFilters();
    expect(state.harnessTaskType,).toBe("",);
    expect(state.harnessModelFilter,).toBe("",);
    expect(state.harnessProfileFilter,).toBe("",);
    expect(state.harnessSearch,).toBe("",);
    expect(calls[0],).toBe("/api/v1/harness/runs?limit=50",);
  });

  test("a 403 renders a readable message instead of a blank table", async () => {
    route({ runsStatus: 403, statsStatus: 403, },);
    const state = freshState();
    await state.loadHarness();

    expect(state.harnessError,).not.toBe("",);
    expect(state.harnessError,).not.toContain("harness.errorForbidden",);
    expect(state.harnessError.toLowerCase(),).toContain("permission",);
    expect(state.harnessRunRows,).toEqual([],);
    // Error state must not masquerade as an empty-data state.
    expect(state.harnessRunsEmpty(),).toBe(false,);
  });

  test("a refused models request leaves the runs table and the stat cards alone", async () => {
    route({ modelsStatus: 403, },);
    const state = freshState();
    await state.loadHarness();

    expect(state.harnessRunRows,).toHaveLength(1,);
    expect(state.harnessStatCards,).toHaveLength(6,);
    expect(state.harnessModelsError.toLowerCase(),).toContain("permission",);
    // The tab-level banner stays clear: it hides the whole tab content.
    expect(state.harnessError,).toBe("",);
  });

  test("a 403 on stats alone still leaves the runs table populated", async () => {
    route({ statsStatus: 403, },);
    const state = freshState();
    await state.loadHarness();

    expect(state.harnessRunRows,).toHaveLength(1,);
    expect(state.harnessError.toLowerCase(),).toContain("permission",);
  });

  test("an empty run list renders the empty state", async () => {
    route({ runs: { items: [], }, },);
    const state = freshState();
    await state.loadHarness();

    expect(state.harnessRunRows,).toEqual([],);
    expect(state.harnessRunsEmpty(),).toBe(true,);
    expect(state.harnessStatCards,).toHaveLength(6,);
  });

  test("a network failure surfaces an error and leaves the loading flag cleared", async () => {
    route({ rejectRuns: true, rejectStats: true, },);
    const state = freshState();
    await state.loadHarness();

    expect(state.loadingHarness,).toBe(false,);
    expect(state.harnessError,).not.toBe("",);
    expect(state.harnessRunsEmpty(),).toBe(false,);
  });

  test("an unexpected payload shape toasts and falls back to an empty list", async () => {
    route({ runs: { items: [{ runId: 7, },], }, stats: { totals: "nope", }, },);
    const state = freshState();
    await state.loadHarness();

    expect(state.harnessRunRows,).toEqual([],);
    expect(toasts.filter((toast,) => toast.type === "error").length,).toBe(2,);

    // The rejected stats body falls back to the empty rollup, so the cards
    // read exactly the cards the empty rollup builds.
    expect(state.harnessStatCards.map((card,) => card.value),).toEqual(
      buildStatCards(EMPTY_STATS,).map((card,) => card.value),
    );
  });
});

describe("adminHarness.filteredHarnessRuns", () => {
  test("matches task, model and branch, case-insensitively", async () => {
    route({
      runs: { items: [RUN, { ...RUN, runId: "run-2", task: "write docs", model: "opus", branch: "main", },], },
    },);

    const state = freshState();
    await state.loadHarness();

    state.harnessSearch = "DOCS";
    expect(state.filteredHarnessRuns().map((row,) => row.runId),).toEqual(["run-2",],);

    state.harnessSearch = "opus";
    expect(state.filteredHarnessRuns().map((row,) => row.runId),).toEqual(["run-2",],);

    state.harnessSearch = "feat/x";
    expect(state.filteredHarnessRuns().map((row,) => row.runId),).toEqual(["run-1",],);

    state.harnessSearch = "nothing-here";
    expect(state.filteredHarnessRuns(),).toEqual([],);
    expect(state.harnessRunsEmpty(),).toBe(true,);
  });
});

describe("adminHarness.openHarnessRun", () => {
  test("fetches the detail record and shapes it for the activity view", async () => {
    route({},);
    const state = freshState();
    await state.openHarnessRun("run-1",);

    expect(state.harnessRunId,).toBe("run-1",);
    expect(state.loadingHarnessDetail,).toBe(false,);
    expect(state.harnessDetail?.tools,).toEqual(["read", "edit",],);
    expect(state.harnessDetail?.duration,).toBe("1.5s",);
    expect(calls,).toEqual(["/api/v1/harness/runs/run-1",],);

    state.closeHarnessRun();
    expect(state.harnessRunId,).toBe("",);
    expect(state.harnessDetail,).toBeNull();
  });

  test("a 403 on the detail fetch is a readable state, not a crash", async () => {
    route({ detailStatus: 403, },);
    const state = freshState();
    await state.openHarnessRun("run-1",);

    expect(state.harnessDetail,).toBeNull();
    expect(state.harnessError.toLowerCase(),).toContain("permission",);
    expect(state.loadingHarnessDetail,).toBe(false,);
  });

  test("a rejected detail fetch is logged and surfaced", async () => {
    route({},);
    globalState.apiFetch = (url,) => {
      if (url.startsWith("/api/v1/harness/runs/",)) { throw new Error("offline",); }
      return handler(url,);
    };

    const state = freshState();
    await state.openHarnessRun("run-1",);

    expect(state.harnessDetail,).toBeNull();
    expect(state.harnessError,).not.toBe("",);
  });
});

describe("adminHarness.loadHarnessUsage", () => {
  test("decodes ledger rows and the admin-only metric families", async () => {
    handler = async (url,) => {
      if (url === "/api/v1/harness/metrics") {
        return new Response([
          "# HELP loop_lore_harness_dispatch_total dispatches",
          "# TYPE loop_lore_harness_dispatch_total counter",
          'loop_lore_harness_dispatch_total{task_type="harnessCode"} 4',
          'loop_lore_harness_profile_available{profile="omp"} 1',
          "loop_lore_harness_process_cpu_seconds_total 12",
        ].join("\n",),);
      }

      if (url === "/api/v1/harness/usage") {
        return Response.json({
          items: [
            {
              profile: "omp",
              dispatchesInWindow: 3,
              tokensInDay: 1200,
              quotaResetAt: 1_800_000_000_000,
              quotaSurface: "omp-ext",
              breakerOpen: true,
              breakerTrips: 2,
              breakerCooldownRemainingMs: 1_500,
              tokensPerDayCap: 2000,
              remainingTokensInDay: 800,
              rpmCap: 5,
              remainingDispatches: 2,
            },
            {
              profile: "codex",
              dispatchesInWindow: 0,
              tokensInDay: 0,
              quotaResetAt: null,
              quotaSurface: "none",
              breakerOpen: false,
              breakerTrips: 0,
              breakerCooldownRemainingMs: 0,
              tokensPerDayCap: null,
              remainingTokensInDay: null,
              rpmCap: null,
              remainingDispatches: null,
            },
          ],
        },);
      }

      return new Response("", { status: 404, },);
    };

    const state = freshState();
    await state.loadHarnessUsage();

    expect(adminHarness.loadHarnessUsage,).toBe(harnessUsage.loadHarnessUsage,);
    expect(state.harnessUsageRows,).toEqual([
      {
        profile: "omp",
        dispatchesInWindow: 3,
        tokensInDay: 1200,
        quotaResetAt: 1_800_000_000_000,
        quotaSurface: "omp-ext",
        breakerOpen: true,
        breakerTrips: 2,
        breakerCooldownRemainingMs: 1_500,
        tokensPerDayCap: 2000,
        remainingTokensInDay: 800,
        rpmCap: 5,
        remainingDispatches: 2,
      },
      {
        profile: "codex",
        dispatchesInWindow: 0,
        tokensInDay: 0,
        quotaResetAt: null,
        quotaSurface: "none",
        breakerOpen: false,
        breakerTrips: 0,
        breakerCooldownRemainingMs: 0,
        tokensPerDayCap: null,
        remainingTokensInDay: null,
        rpmCap: null,
        remainingDispatches: null,
      },
    ],);

    expect(calls,).toContain("/api/v1/harness/usage",);
    expect(calls,).not.toContain("/api/v1/harness/ledger",);

    expect(state.harnessLedgerRows,).toEqual([
      { profile: "omp", dispatchesInWindow: 3, tokensInDay: 1200, quotaResetAt: 1_800_000_000_000, },
      { profile: "codex", dispatchesInWindow: 0, tokensInDay: 0, quotaResetAt: null, },
    ],);

    expect(state.harnessAdminSignals,).toEqual([
      'loop_lore_harness_dispatch_total{task_type="harnessCode"} 4',
      'loop_lore_harness_profile_available{profile="omp"} 1',
    ],);
  });
});

describe("adminHarness grading panel", () => {
  test("escapes injected run labels and renders unknown stats", () => {
    const html = renderHarnessGradingPanel({
      runs: [{
        kind: "<img src=x onerror=alert(1)>",
        status: "completed",
        rubricVersion: 'v1" onload="bad()"',
        windowStart: "2026-12-05T00:00:00.000Z",
        windowEnd: "2026-12-05T01:00:00.000Z",
        startedAt: "2026-12-05T01:00:00.000Z",
        finishedAt: "2026-12-05T01:00:01.000Z",
        stats: { observations: null, skipped: null, groups: null, characteristics: null, },
      },],
      truncated: false,
    },);

    expect(html,).not.toContain("<img src=x",);
    expect(html,).toContain("&lt;img src=x onerror=alert(1)&gt;",);
    expect(html,).toContain("onload=&quot;bad()&quot;",);
    expect(html,).toContain("<td>unknown</td>",);
    expect(html,).toContain('data-testid="harness-grading-runs"',);
  });

  test("loadHarness fills grading runs from the admin endpoint", async () => {
    route({
      grading: {
        rows: [{
          kind: "shadow",
          status: "completed",
          rubricVersion: "v1",
          windowStart: "2026-12-05T00:00:00.000Z",
          windowEnd: "2026-12-05T01:00:00.000Z",
          startedAt: "2026-12-05T01:00:00.000Z",
          finishedAt: "2026-12-05T01:00:01.000Z",
          stats: { observations: 4, skipped: null, groups: 1, characteristics: 2, },
        },],
        truncated: true,
      },
    },);

    const state = freshState();
    await state.loadHarness();
    expect(state.harnessGradingRuns.length,).toBe(1,);
    expect(state.harnessGradingTruncated,).toBe(true,);
  });
});
