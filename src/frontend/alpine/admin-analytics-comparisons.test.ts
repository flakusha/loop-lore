// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import {
  adminAnalyticsComparisons,
  type ComparisonLeaderboardRow,
  type ComparisonRow,
  renderComparisonsAnalyticsPanel,
} from "./admin-analytics-comparisons";

const globalState = globalThis as unknown as {
  apiFetch?: (url: string, opts?: RequestInit,) => Promise<Response>;
};

const originalFetch = globalState.apiFetch;
let calls: Array<{ url: string; opts?: RequestInit }> = [];
let handler: (url: string,) => Promise<Response> = async () => Response.json({},);

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  globalState.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url,);
  };
},);

afterEach(() => {
  globalState.apiFetch = originalFetch;
},);

function makeState() {
  return {
    ...adminAnalyticsComparisons,
    comparisonLeaderboard: [] as ComparisonLeaderboardRow[],
    comparisons: [] as ComparisonRow[],
    comparisonsLoading: false,
    comparisonsError: false,
  };
}

const leaderboardRow = (over: Partial<ComparisonLeaderboardRow> = {},): ComparisonLeaderboardRow => ({
  reference_model: "gpt-4",
  totalComparisons: 3,
  betterCount: 2,
  worseCount: 1,
  sameCount: 0,
  avgConfidence: 0.8,
  ...over,
});

const comparisonRow = (over: Partial<ComparisonRow> = {},): ComparisonRow => ({
  id: "c1",
  message_id: "m1",
  user_id: "u1",
  reference_model: "gpt-4",
  preference: "better",
  confidence: 0.9,
  created_at: "2026-12-20T00:00:00.000Z",
  ...over,
});

describe("adminAnalyticsComparisons.loadComparisons", () => {
  test("maps both leaderboard and comparisons responses", async () => {
    handler = async (url,) => {
      if (url === "/api/v1/analytics/comparisons/leaderboard") {
        return Response.json({ leaderboard: [leaderboardRow(),], },);
      }

      if (url === "/api/v1/analytics/comparisons") {
        return Response.json({ comparisons: [comparisonRow(),], },);
      }

      return Promise.reject(Object.assign(new Error("HTTP 404",), { status: 404, body: { error: "not found", }, },),);
    };

    const state = makeState();
    await state.loadComparisons();

    expect(calls.map((c,) => c.url),).toEqual([
      "/api/v1/analytics/comparisons/leaderboard",
      "/api/v1/analytics/comparisons",
    ],);

    expect(state.comparisonLeaderboard,).toHaveLength(1,);
    expect(state.comparisonLeaderboard[0]?.reference_model,).toBe("gpt-4",);
    expect(state.comparisons,).toHaveLength(1,);
    expect(state.comparisons[0]?.preference,).toBe("better",);
    expect(state.comparisonsLoading,).toBe(false,);
    expect(state.comparisonsError,).toBe(false,);
  });

  test("one failed endpoint leaves only its side empty", async () => {
    handler = async (url,) =>
      url === "/api/v1/analytics/comparisons"
        ? Response.json({ comparisons: [comparisonRow(),], },)
        : Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, body: "nope", },),);

    const state = makeState();
    state.comparisonLeaderboard = [leaderboardRow(),];
    state.comparisons = [comparisonRow({ id: "stale", },),];
    await state.loadComparisons();

    expect(state.comparisonLeaderboard,).toEqual([],);
    expect(state.comparisons,).toHaveLength(1,);
    expect(state.comparisons[0]?.id,).toBe("c1",);
    expect(state.comparisonsError,).toBe(true,);
    expect(state.comparisonsLoading,).toBe(false,);
  });

  test("both failed endpoints leave empty arrays and clear stale rows", async () => {
    handler = async () => Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, body: "nope", },),);
    const state = makeState();
    state.comparisonLeaderboard = [leaderboardRow(),];
    state.comparisons = [comparisonRow(),];
    await state.loadComparisons();

    expect(state.comparisonLeaderboard,).toEqual([],);
    expect(state.comparisons,).toEqual([],);
    expect(state.comparisonsError,).toBe(true,);
  });

  test("malformed and wrong-shape JSON leaves arrays empty", async () => {
    handler = async (url,) =>
      url === "/api/v1/analytics/comparisons/leaderboard"
        ? new Response("not json", { status: 200, },)
        : Response.json({ comparisons: { nope: true, }, },);

    const state = makeState();
    await state.loadComparisons();

    expect(state.comparisonLeaderboard,).toEqual([],);
    expect(state.comparisons,).toEqual([],);
    expect(state.comparisonsError,).toBe(true,);
  });
});

describe("renderComparisonsAnalyticsPanel", () => {
  test("escapes injected DB strings and renders leaderboard counts", () => {
    const html = renderComparisonsAnalyticsPanel({
      leaderboard: [leaderboardRow({
        reference_model: "<img src=x onerror=alert(1)>",
        betterCount: 7,
        worseCount: 2,
        sameCount: 1,
      },),],
      comparisons: [comparisonRow({
        reference_model: "<script>alert(1)</script>",
        preference: '" onmouseover="alert(1)',
      },),],
    },);

    expect(html,).not.toContain("<img src=x",);
    expect(html,).not.toContain("<script>",);
    expect(html,).toContain("&lt;img src=x onerror=alert(1)&gt;",);
    expect(html,).toContain("&lt;script&gt;alert(1)&lt;/script&gt;",);
    expect(html,).toContain("&quot; onmouseover=&quot;alert(1)",);
    expect(html,).toContain("<td>7</td>",);
    expect(html,).toContain("<td>2</td>",);
    expect(html,).toContain("<td>1</td>",);
    expect(html,).toContain('data-testid="analytics-comparisons-leaderboard"',);
    expect(html,).toContain('data-testid="analytics-comparisons-table"',);
  });

  test("renders unknown for null confidence instead of zero", () => {
    const html = renderComparisonsAnalyticsPanel({
      leaderboard: [leaderboardRow({ avgConfidence: null, sameCount: null, },),],
      comparisons: [comparisonRow({ confidence: null, },),],
    },);

    expect(html,).toContain("<td>unknown</td>",);
    expect(html,).not.toContain("<td>0</td>",);
  });

  test("renders empty states when both cuts have no rows", () => {
    const html = renderComparisonsAnalyticsPanel({ leaderboard: [], comparisons: [], },);
    expect(html,).toContain("No leaderboard rows recorded",);
    expect(html,).toContain("No comparisons recorded",);
    expect(html,).toContain('data-testid="analytics-comparisons-leaderboard"',);
    expect(html,).toContain('data-testid="analytics-comparisons-table"',);
  });

  test("renders the error state instead of misleading empty states", () => {
    const html = renderComparisonsAnalyticsPanel({ leaderboard: [], comparisons: [], error: true, },);
    expect(html,).toContain('data-testid="analytics-comparisons-error"',);
    expect(html,).toContain("Could not load comparisons",);
    expect(html,).not.toContain("No leaderboard rows recorded",);
    expect(html,).not.toContain("No comparisons recorded",);
  });

  test("renders all 25 leaderboard and 25 comparison rows without truncation", () => {
    const leaderboard = Array.from({ length: 25, }, (_, i,) => leaderboardRow({ reference_model: `leader-${i}`, },),);
    const comparisons = Array.from(
      { length: 25, },
      (_, i,) => comparisonRow({ reference_model: `comparison-${i}`, },),
    );

    const html = renderComparisonsAnalyticsPanel({ leaderboard, comparisons, },);

    const leaderboardSection = html.split('data-testid="analytics-comparisons-leaderboard"',)[1]
      ?.split('data-testid="analytics-comparisons-table"',)[0] ?? "";

    const comparisonsSection = html.split('data-testid="analytics-comparisons-table"',)[1] ?? "";

    expect(leaderboardSection.match(/<tr>/g,)?.length,).toBe(26,);
    expect(comparisonsSection.match(/<tr>/g,)?.length,).toBe(26,);
    expect(leaderboardSection,).toContain("<td>leader-24</td>",);
    expect(comparisonsSection,).toContain("<td>comparison-24</td>",);
  });
});

describe("admin analytics comparisons wiring", () => {
  test("admin.html mounts the comparisons markup hook", () => {
    const view = readFileSync(join(import.meta.dir, "..", "..", "views", "admin.html",), "utf8",);
    expect(view,).toContain(`x-html="comparisonsAnalyticsMarkup()"`,);
    expect(view,).toContain(`data-testid="analytics-comparisons-panel"`,);
  });

  test("analytics refresh reloads comparisons too", () => {
    const panel = readFileSync(
      join(import.meta.dir, "..", "..", "components", "admin", "analytics-panel.html",),
      "utf8",
    );

    expect(panel,).toContain('@click="loadAnalytics(); loadComparisons()"',);
  });
});
