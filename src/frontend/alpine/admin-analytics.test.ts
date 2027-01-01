import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { adminAnalytics, type LlmUsageRollupRow, renderGradingAnalyticsPanel, } from "./admin-analytics";

const globalState = globalThis as unknown as {
  apiFetch?: (url: string, opts?: RequestInit,) => Promise<Response>;
  showToast?: (type: string, message: string,) => void;
};

const originalFetch = globalState.apiFetch;
const originalToast = globalState.showToast;
let handler: (url: string,) => Promise<Response> = async () => Response.json({},);
let toasts: { type: string; message: string }[] = [];

beforeEach(() => {
  toasts = [];
  handler = async () => Response.json({},);
  globalState.apiFetch = (url,) => handler(url,);
  globalState.showToast = (type, message,) => {
    toasts.push({ type, message, },);
  };
},);

afterEach(() => {
  globalState.apiFetch = originalFetch;
  globalState.showToast = originalToast;
},);

/** Fresh copy of the slice so mutations don't leak between tests. */
function makeState() {
  return {
    ...adminAnalytics,
    dailyStats: [] as { count: number; active_users: number; date: string }[],
    errorEvents: [] as typeof adminAnalytics.errorEvents,
    analyticsModelEvents: [] as typeof adminAnalytics.analyticsModelEvents,
    analyticsCharacters: [] as {
      id: string;
      name: string;
      totalMessages: number;
      totalTokens: number;
      avgResponseLength: number;
      tokensPerMessage: number;
    }[],
    analyticsDailyBars: [] as { date: string; count: number; pct: number }[],
    analyticsLatencyBars: [] as { label: string; count: number; pct: number }[],
    analyticsRoleSegments: [] as { role: string; label: string; tokens: number; color: string; pct: number }[],
    conversationOverview: {
      ...adminAnalytics.conversationOverview,
      tokensByRole: { user: 0, assistant: 0, system: 0, },
      latencyBuckets: [],
      topChats: [],
    },
  };
}

function routeResponses(): void {
  handler = async (url,) => {
    if (url.startsWith("/api/v1/telemetry/analytics/summary",)) {
      return Response.json({ total: 5, distinct_sessions: 2, distinct_users: 1, },);
    }

    if (url.startsWith("/api/v1/telemetry/analytics/daily",)) {
      return Response.json([
        { date: "2026-10-01", count: 3, active_users: 1, },
        { date: "2026-10-02", count: 6, active_users: 2, },
      ],);
    }

    if (url.startsWith("/api/v1/telemetry/analytics/errors",)) {
      return Response.json([{
        event_type: "generation.failed",
        source: "server",
        created_at: "2026-10-03T00:00:00.000Z",
        occurrences: 2,
      },],);
    }

    if (url.startsWith("/api/v1/telemetry/analytics/models",)) {
      return Response.json([
        { event_type: "generation.started", count: 7, },
        { event_type: "generation.failed", count: 2, },
      ],);
    }

    if (url.startsWith("/api/v1/telemetry/analytics/llm-usage",)) {
      return Response.json({ rollups: [], totalGroups: 0, sinceIso: "", untilIso: "", },);
    }

    if (url.startsWith("/api/v1/telemetry/analytics/purge",)) { return Response.json({ ok: true, },); }
    if (url === "/api/v1/analytics/overview") {
      return Response.json({
        totalMessages: 2,
        totalTokens: 300,
        tokensByRole: { user: 100, assistant: 200, system: 0, },
        averageSessionLength: 1,
        totalGenerations: 2,
        avgLatencyMs: 1000,
        latencyBuckets: [{ label: "<500ms", count: 1, }, { label: "500-1000ms", count: 2, },],
        costEstimate: 0,
        topChats: [],
      },);
    }

    if (url === "/api/v1/analytics/characters") {
      return Response.json({
        characters: [{
          id: "c1",
          name: "Char A",
          totalMessages: 2,
          totalTokens: 200,
          avgResponseLength: 14,
          tokensPerMessage: 100,
        },],
      },);
    }

    if (url === "/api/v1/analytics/quality") {
      return Response.json({
        totals: {
          generations: 4,
          withQualityMetrics: 3,
          promptTokens: 100,
          completionTokens: 200,
          totalTokens: 300,
          avgLatencyMs: 800,
          avgTokensPerSecond: 40,
          avgRepetitionRate: 0.05,
        },
        byModel: [
          {
            model: "m1",
            provider: "p1",
            generations: 3,
            promptTokens: 60,
            completionTokens: 120,
            totalTokens: 180,
            avgLatencyMs: 400,
            avgTokensPerSecond: 60,
            avgRepetitionRate: 0.01,
          },
          {
            model: "m2",
            provider: "p1",
            generations: 1,
            promptTokens: 40,
            completionTokens: 80,
            totalTokens: 120,
            avgLatencyMs: 800,
            avgTokensPerSecond: 20,
            avgRepetitionRate: 0.09,
          },
        ],
        trend: [
          {
            date: "2026-10-01",
            generations: 2,
            totalTokens: 100,
            avgLatencyMs: 400,
            avgTokensPerSecond: 60,
            avgRepetitionRate: 0.02,
          },
          {
            date: "2026-10-02",
            generations: 2,
            totalTokens: 200,
            avgLatencyMs: 800,
            avgTokensPerSecond: 30,
            avgRepetitionRate: 0.08,
          },
        ],
        finishReasons: [{ reason: "stop", count: 3, }, { reason: "length", count: 1, },],
      },);
    }

    return new Response("", { status: 404, },);
  };
}

describe("adminAnalytics.loadAnalytics", () => {
  test("projects overview, daily and character data into chart-ready bars", async () => {
    const state = makeState();
    routeResponses();
    await state.loadAnalytics();

    expect(state.analyticsSummary.total,).toBe(5,);
    expect(state.errorEvents,).toEqual([{
      event_type: "generation.failed",
      source: "server",
      created_at: "2026-10-03T00:00:00.000Z",
      occurrences: 2,
    },],);

    // Role segments sum to the role token total; percentages round to 33/67.
    expect(state.analyticsRoleSegments.map((s,) => s.tokens),).toEqual([100, 200, 0,],);
    expect(state.analyticsRoleSegments.map((s,) => s.pct),).toEqual([33, 67, 0,],);
    // Daily bars scale to the busiest day (6 -> 100%, 3 -> 50%).
    expect(state.analyticsDailyBars.map((b,) => b.pct),).toEqual([50, 100,],);
    // Latency histogram scales to its own max (2 -> 100%, 1 -> 50%).
    expect(state.analyticsLatencyBars.map((b,) => b.pct),).toEqual([50, 100,],);
    expect(state.analyticsCharacters,).toHaveLength(1,);
    expect(state.analyticsCharacters[0]?.tokensPerMessage,).toBe(100,);
    expect(state.loadingAnalytics,).toBe(false,);
  });

  test("toasts and leaves chart state untouched when a request rejects", async () => {
    const state = makeState();
    routeResponses();
    const base = handler;
    handler = (url,) => url === "/api/v1/analytics/characters" ? Promise.reject(new Error("offline",),) : base(url,);
    await state.loadAnalytics();
    expect(toasts,).toHaveLength(1,);
    expect(toasts[0]!.type,).toBe("error",);
    expect(state.loadingAnalytics,).toBe(false,);
    expect(state.analyticsCharacters,).toHaveLength(0,);
  });

  test("loads per-model generation event counts", async () => {
    const state = makeState();
    routeResponses();
    await state.loadAnalytics();

    expect(state.analyticsModelEvents,).toEqual([
      { event_type: "generation.started", count: 7, },
      { event_type: "generation.failed", count: 2, },
    ],);
  });

  test("projects quality metrics into chart-ready bars", async () => {
    const state = makeState();
    routeResponses();
    await state.loadAnalytics();

    expect(state.analyticsQualityTotals?.generations,).toBe(4,);
    // Trend bars scale per metric to their own max (400 -> 50%, 800 -> 100%).
    expect(state.analyticsQualityTrend.map((r,) => r.latencyPct),).toEqual([50, 100,],);
    expect(state.analyticsQualityTrend.map((r,) => r.tokensPerSecondPct),).toEqual([100, 50,],);
    // Model bars scale to the slowest / fastest model.
    expect(state.analyticsQualityModels.map((m,) => m.latencyPct),).toEqual([50, 100,],);
    expect(state.analyticsQualityModels.map((m,) => m.tokensPerSecondPct),).toEqual([100, 33,],);
    expect(state.analyticsQualityFinishReasons.map((r,) => r.pct),).toEqual([100, 33,],);
    expect(toasts,).toHaveLength(0,);
  });

  test("keeps quality state empty and does not toast when the quality request fails", async () => {
    const state = makeState();
    routeResponses();
    const base = handler;
    handler = (url,) => url === "/api/v1/analytics/quality" ? Promise.reject(new Error("offline",),) : base(url,);
    await state.loadAnalytics();

    expect(toasts,).toHaveLength(0,);
    expect(state.analyticsQualityTotals,).toBeNull();
    expect(state.analyticsQualityTrend,).toHaveLength(0,);
    expect(state.analyticsQualityModels,).toHaveLength(0,);
    expect(state.analyticsCharacters,).toHaveLength(1,);
  });

  test("does not toast when the quality response body is not valid JSON", async () => {
    const state = makeState();
    routeResponses();
    const base = handler;
    const badBody = new Response("not json", { status: 200, },);
    handler = (url,) => (url === "/api/v1/analytics/quality" ? Promise.resolve(badBody,) : base(url,));

    await state.loadAnalytics();

    expect(toasts,).toHaveLength(0,);
    expect(state.analyticsQualityTotals,).toBeNull();
    expect(state.analyticsCharacters,).toHaveLength(1,);
  });

  test("does not toast when the quality request answers with an error status", async () => {
    const state = makeState();
    routeResponses();
    const base = handler;
    handler = (url,) =>
      url === "/api/v1/analytics/quality"
        ? Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, body: "err", },),)
        : base(url,);

    await state.loadAnalytics();

    expect(toasts,).toHaveLength(0,);
    expect(state.analyticsQualityTotals,).toBeNull();
  });

  test("clears stale quality data when a later refresh fails", async () => {
    const state = makeState();
    routeResponses();
    await state.loadAnalytics();
    expect(state.analyticsQualityTotals?.generations,).toBe(4,);

    const base = handler;
    handler = (url,) => url === "/api/v1/analytics/quality" ? Promise.reject(new Error("offline",),) : base(url,);
    await state.loadAnalytics();

    expect(toasts,).toHaveLength(0,);
    expect(state.analyticsQualityTotals,).toBeNull();
    expect(state.analyticsQualityTrend,).toHaveLength(0,);
  });
});

describe("adminAnalytics.purgeAnalytics", () => {
  test("toasts success and reloads analytics", async () => {
    const state = makeState();
    routeResponses();
    await state.purgeAnalytics();
    expect(toasts.some((toast,) => toast.type === "success"),).toBe(true,);
    expect(state.purgingAnalytics,).toBe(false,);
  });

  test("includes the required purge confirmation token", async () => {
    const state = makeState();
    routeResponses();
    let purgeUrl = "";
    const base = handler;
    handler = async (url,) => {
      if (url.startsWith("/api/v1/telemetry/analytics/purge",)) {
        purgeUrl = url;
        return Response.json({ ok: true, },);
      }

      return base(url,);
    };

    await state.purgeAnalytics();

    const request = new URL(purgeUrl, "http://localhost",);
    expect(request.searchParams.get("days",),).toBe("90",);
    expect(request.searchParams.get("confirm",),).toBe("PURGE",);
  });

  test("toasts the server message when the purge fails", async () => {
    const state = makeState();
    routeResponses();
    const base = handler;
    handler = async (url,) =>
      url.startsWith("/api/v1/telemetry/analytics/purge",)
        ? Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, body: { message: "nope", }, },),)
        : await base(url,);

    await state.purgeAnalytics();
    expect(toasts,).toEqual([{ type: "error", message: "nope", },],);
    expect(state.purgingAnalytics,).toBe(false,);
  });
});

describe("adminAnalytics grading panel", () => {
  /** Minimal usage row for the LLM usage part of the panel. */
  function usage(overrides: Partial<LlmUsageRollupRow> = {},): LlmUsageRollupRow {
    return {
      model: "m",
      provider: "p",
      calls: 3,
      successes: 3,
      failures: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cachedInputTokens: 0,
      cacheCreationInputTokens: 0,
      tokenEvents: 0,
      avgLatencyMs: 100,
      latencyEvents: 1,
      costStatus: "missing",
      ...overrides,
    };
  }

  test("escapes injected DB strings in decisions and LLM usage rows", () => {
    const html = renderGradingAnalyticsPanel({
      characteristics: [{ provider: "p", model: "m", verdict: "good", confidence: 0.8, },],
      decisions: [{
        provider: 'p" onmouseover="alert(1)"',
        model: "<img src=x onerror=alert(1)>",
        decision: "good",
        characteristics: 2,
        avgConfidence: 0.8,
        sampleCount: 10,
      },],
      llmUsage: [usage({ model: "<script>alert(1)</script>", },),],
      truncated: false,
    },);

    expect(html,).not.toContain("<img src=x",);
    expect(html,).not.toContain("<script>",);
    expect(html,).toContain("&lt;img src=x onerror=alert(1)&gt;",);
    expect(html,).toContain("&lt;script&gt;alert(1)&lt;/script&gt;",);
    expect(html,).toContain("onmouseover=&quot;alert(1)&quot;",);
    expect(html,).toContain('data-testid="analytics-grading-decisions"',);
    expect(html,).toContain('data-testid="analytics-llm-usage-grading"',);
  });

  test("renders unknown instead of zero for missing confidence, samples and latency", () => {
    const html = renderGradingAnalyticsPanel({
      characteristics: [],
      decisions: [{
        provider: "p",
        model: "m",
        decision: "unknown",
        characteristics: 1,
        avgConfidence: null,
        sampleCount: null,
      },],
      llmUsage: [usage({ avgLatencyMs: 0, latencyEvents: 0, },),],
      truncated: false,
    },);

    expect(html,).toContain("<td>unknown</td>",);
    expect(html,).not.toContain("<td>0</td>",);
  });

  test("renders all fetched decisions and LLM usage rows", () => {
    const decisions = Array.from({ length: 25, }, (_, i,) => ({
      provider: "p",
      model: `decision-${i}`,
      decision: "good",
      characteristics: 1,
      avgConfidence: 0.8,
      sampleCount: 1,
    }),);

    const llmUsage = Array.from({ length: 15, }, (_, i,) => usage({ model: `usage-${i}`, },),);

    const html = renderGradingAnalyticsPanel({
      characteristics: [],
      decisions,
      llmUsage,
      truncated: false,
    },);

    const decisionsStart = html.indexOf(`data-testid="analytics-grading-decisions"`,);
    const usageStart = html.indexOf(`data-testid="analytics-llm-usage-grading"`,);
    const decisionsHtml = html.slice(decisionsStart, usageStart,);
    const usageHtml = html.slice(usageStart,);

    expect(decisionsHtml.match(/<tr>/g,)?.length,).toBe(decisions.length + 1,);
    expect(usageHtml.match(/<tr>/g,)?.length,).toBe(llmUsage.length + 1,);
    for (const r of decisions) {
      expect(decisionsHtml,).toContain(`<td>${r.model}</td>`,);
    }

    for (const r of llmUsage) {
      expect(usageHtml,).toContain(`<td>${r.model}</td>`,);
    }
  });

  test("loadAnalytics populates grading state from the admin endpoints", async () => {
    routeResponses();
    const previous = handler;
    handler = async (url,) => {
      if (url.startsWith("/api/v1/admin/grading/characteristics",)) {
        return Response.json({ rows: [{ model: "m", verdict: "good", confidence: 0.8, },], truncated: true, },);
      }

      if (url.startsWith("/api/v1/admin/grading/decisions",)) {
        return Response.json({ rows: [{ model: "m", decision: "good", avgConfidence: 0.8, sampleCount: 10, },], },);
      }

      return previous(url,);
    };

    const state = makeState();
    await state.loadAnalytics();
    expect(state.gradingCharacteristics.length,).toBe(1,);
    expect(state.gradingTruncated,).toBe(true,);
    expect(state.gradingDecisions.length,).toBe(1,);
    expect(toasts.length,).toBe(0,);
  });
});

describe("conversation analytics scope label", () => {
  test("labels the caller-scoped overview block as the admin's own chats", () => {
    const panel = readFileSync(
      join(import.meta.dir, "..", "..", "components", "admin", "analytics-panel.html",),
      "utf8",
    );

    expect(panel,).toContain(`{{{t("admin.analyticsPanel.ownAnalytics")}}}`,);
    expect(panel,).toContain(`{{{t("admin.analyticsPanel.topChats")}}}`,);
    expect(panel,).not.toContain(">Conversation Analytics<",);
  });
});
