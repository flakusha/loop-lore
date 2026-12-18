// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import {
  buildResult,
  doFetch,
  doFetchText,
  loadMetricsText,
  loadReports,
  loadRunDetail,
  loadRuns,
  loadStats,
  loadUsage,
  postAction,
  setFetch,
} from "./api";
import type { HarnessProfileUsage, HarnessRunDetail, } from "./types";

interface CallRecord {
  url: string;
  search: string;
  limit: number | undefined;
}
let calls: CallRecord[] = [];

/**
 * Resource contract — each test owns its own `calls` recorder (rebound in
 * `beforeEach`) and installs its own fetch stub via `setFetch`, which swaps a
 * module-level binding in api.ts with no scope back to it. Restoring in
 * `afterEach` rather than once in `afterAll` keeps the binding clean between
 * tests and later files in the same process even when a test fails partway
 * through; verified by temporarily deleting the restore: a probe file run after
 * this one still got "admin only" back from the 403 stub installed here.
 */
afterEach(() => {
  setFetch(safeFetch,);
},);

function makeMockSafeFetch<T,>(response: FetchResult<T>,) {
  return async (url: string, _opts?: SafeFetchOptions,) => {
    const u = new URL(url,);
    calls.push({
      url: u.pathname,
      search: u.search,
      limit: u.searchParams.has("limit",) ? Number(u.searchParams.get("limit",),) : undefined,
    },);

    return response;
  };
}

describe("loadRuns", () => {
  beforeEach(() => {
    calls = [];
  },);

  it("calls GET /api/v1/harness/runs with limit=N", async () => {
    const mockResult: FetchResult<{ items: unknown[] }> = {
      ok: true,
      data: { items: [], },
      status: 200,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    await loadRuns(42, undefined,);
    expect(calls.length,).toBe(1,);
    expect(calls[0]!.url,).toBe("/api/v1/harness/runs",);
    expect(calls[0]!.limit,).toBe(42,);
  });

  it("returns ok result with items array on success", async () => {
    const mockResult: FetchResult<{ items: [{ runId: "r1" },] }> = {
      ok: true,
      data: { items: [{ runId: "r1", },], },
      status: 200,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    const result = await loadRuns(25, "tok123",);
    expect(result.ok,).toBe(true,);
  });

  it("returns error with 'admin only' on 403", async () => {
    const mockResult: FetchResult<never> = {
      ok: false,
      error: new Error("Forbidden",),
      status: 403,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    const result = await loadRuns(25, undefined,);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error,).toBe("admin only",);
      expect(result.status,).toBe(403,);
    }
  });

  it("returns error string on network failure", async () => {
    const mockResult: FetchResult<never> = {
      ok: false,
      error: new Error("ECONNREFUSED",),
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    const result = await loadRuns(25, undefined,);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(typeof result.error,).toBe("string",);
      expect(result.error,).not.toBe("admin only",);
    }
  });

  it("passes sessionToken in auth header", async () => {
    let capturedToken: string | undefined;
    const mockResult: FetchResult<{ items: [] }> = {
      ok: true,
      data: { items: [], },
      status: 200,
      headers: new Headers(),
    };

    const mockSf = async (_url: string, opts?: SafeFetchOptions,) => {
      const auth = opts?.auth as { sessionToken?: string } | undefined;
      capturedToken = auth?.sessionToken;
      return mockResult;
    };

    setFetch(mockSf as Parameters<typeof setFetch>[0],);
    await loadRuns(10, "my-super-secret-token",);
    expect(capturedToken,).toBe("my-super-secret-token",);
  });
});

describe("loadRunDetail", () => {
  beforeEach(() => {
    calls = [];
  },);

  it("calls GET /api/v1/harness/runs/:runId", async () => {
    const mockResult: FetchResult<{ runId: "run-99" }> = {
      ok: true,
      data: { runId: "run-99", },
      status: 200,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    await loadRunDetail("run-99", undefined,);
    expect(calls.length,).toBe(1,);
    expect(calls[0]!.url,).toBe("/api/v1/harness/runs/run-99",);
  });

  it("returns error with 'admin only' on 403", async () => {
    const mockResult: FetchResult<never> = {
      ok: false,
      error: new Error("Forbidden",),
      status: 403,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    const result = await loadRunDetail("run-x", undefined,);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error,).toBe("admin only",);
      expect(result.status,).toBe(403,);
    }
  });

  it("returns ok with full detail on success", async () => {
    const detail = {
      runId: "run-5",
      task: "test",
      tools: [],
      pattern: "",
      patternDetail: null,
      toolingGap: null,
      msg: null,
      durationMs: 0,
      ts: "",
      taskType: "chat" as const,
      model: "",
      toolCount: 0,
      result: "ok" as const,
      error: null,
      costUsd: 0,
      tokensIn: 0,
      tokensOut: 0,
      branch: null,
      gitSha: null,
      pid: null,
    };

    const mockResult: FetchResult<typeof detail> = {
      ok: true,
      data: detail,
      status: 200,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    const result = await loadRunDetail("run-5", undefined,);
    expect(result.ok,).toBe(true,);
    if (result.ok) { expect(result.data.runId,).toBe("run-5",); }
  });
});

describe("loadStats", () => {
  beforeEach(() => {
    calls = [];
  },);

  it("calls GET /api/v1/harness/stats", async () => {
    const mockResult: FetchResult<{ totals: object }> = {
      ok: true,
      data: { totals: {}, },
      status: 200,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    await loadStats(undefined,);
    expect(calls.length,).toBe(1,);
    expect(calls[0]!.url,).toBe("/api/v1/harness/stats",);
  });

  it("returns error with 'admin only' on 403", async () => {
    const mockResult: FetchResult<never> = {
      ok: false,
      error: new Error("Forbidden",),
      status: 403,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    const result = await loadStats(undefined,);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error,).toBe("admin only",);
      expect(result.status,).toBe(403,);
    }
  });

  // --- URL encoding tests ---

  it("percent-encodes runId containing / in loadRunDetail", async () => {
    calls = [];
    setFetch(
      makeMockSafeFetch({
        ok: true,
        data: {} as HarnessRunDetail,
        status: 200,
        headers: new Headers(),
      },) as Parameters<typeof setFetch>[0],
    );

    await loadRunDetail("abc/def", undefined,);
    expect(calls[0]!.url,).toContain("abc%2Fdef",);
    expect(calls[0]!.url,).not.toContain("abc/def",);
  });

  it("percent-encodes runId containing ? in loadRunDetail", async () => {
    calls = [];
    setFetch(
      makeMockSafeFetch({
        ok: true,
        data: {} as HarnessRunDetail,
        status: 200,
        headers: new Headers(),
      },) as Parameters<typeof setFetch>[0],
    );

    await loadRunDetail("abc?def", undefined,);
    expect(calls[0]!.url,).toContain("abc%3Fdef",);
  });
});

describe("loadReports", () => {
  beforeEach(() => {
    calls = [];
  },);

  it("calls GET /api/v1/harness/reports with the given page window and filters", async () => {
    const mockResult: FetchResult<{ items: unknown[]; total: number }> = {
      ok: true,
      data: { items: [], total: 0, },
      status: 200,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    await loadReports(undefined, { limit: 50, offset: 100, source: "harness", category: "retry_exhausted", },);
    expect(calls.length,).toBe(1,);
    expect(calls[0]!.url,).toBe("/api/v1/harness/reports",);
    expect(calls[0]!.limit,).toBe(50,);
    expect(calls[0]!.search,).toBe("?limit=50&offset=100&source=harness&category=retry_exhausted",);
  });

  it("returns ok result with report rows on success", async () => {
    const mockResult: FetchResult<{ items: { ts: string; tool: string }[]; total: number }> = {
      ok: true,
      data: { items: [{ ts: "2026-12-12T00:00:00Z", tool: "bash", },], total: 1, },
      status: 200,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    const result = await loadReports(undefined,);
    expect(result.ok,).toBe(true,);
    if (result.ok) {
      expect(result.data.total,).toBe(1,);
      expect(result.data.items[0]?.tool,).toBe("bash",);
    }
  });
});

describe("loadUsage", () => {
  beforeEach(() => {
    calls = [];
  },);

  const usageRow = (): HarnessProfileUsage => ({
    profile: "p1",
    dispatchesInWindow: 1,
    tokensInDay: 10,
    quotaResetAt: null,
    quotaSurface: "none",
    breakerOpen: false,
    breakerCooldownRemainingMs: 0,
    breakerTrips: 0,
    tokensPerDayCap: 100,
    remainingTokensInDay: 90,
    rpmCap: 10,
    remainingDispatches: 9,
  });

  it("calls GET /api/v1/harness/usage and returns the rows", async () => {
    const mockResult: FetchResult<{ items: HarnessProfileUsage[] }> = {
      ok: true,
      data: { items: [usageRow(),], },
      status: 200,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    const result = await loadUsage(undefined,);
    expect(calls.length,).toBe(1,);
    expect(calls[0]!.url,).toBe("/api/v1/harness/usage",);
    expect(result.ok,).toBe(true,);
    if (result.ok) {
      expect(result.data.items,).toHaveLength(1,);
      expect(result.data.items[0]!.profile,).toBe("p1",);
    }
  });

  it("returns error with 'admin only' on 403", async () => {
    const mockResult: FetchResult<never> = {
      ok: false,
      error: new Error("Forbidden",),
      status: 403,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    const result = await loadUsage(undefined,);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error,).toBe("admin only",);
      expect(result.status,).toBe(403,);
    }
  });
});

describe("fetch seam", () => {
  it("re-exports the primitives the split modules build on", () => {
    expect(typeof doFetch,).toBe("function",);
    expect(typeof buildResult,).toBe("function",);
    expect(typeof postAction,).toBe("function",);
  });
});

describe("doFetchText", () => {
  it("asks for a plain-text body and forwards the token", async () => {
    calls = [];
    let seen: SafeFetchOptions | undefined;
    const stub = async (url: string, opts?: SafeFetchOptions,) => {
      calls.push({ url: new URL(url,).pathname, search: "", limit: undefined, },);
      seen = opts;
      return { ok: true, data: "# HELP x\nmetric 1", status: 200, headers: new Headers(), } as FetchResult<string>;
    };

    setFetch(stub as Parameters<typeof setFetch>[0],);
    const result = await doFetchText("http://h/api/v1/harness/metrics", "tok",);

    expect(calls[0]!.url,).toBe("/api/v1/harness/metrics",);
    expect(seen?.parseJson,).toBe(false,);
    expect(seen?.auth,).toEqual({ sessionToken: "tok", },);
    expect(result.ok,).toBe(true,);
    if (result.ok) { expect(result.data,).toContain("metric 1",); }
  });
});

describe("loadMetricsText", () => {
  it("reads the metrics endpoint and keeps the exposition text", async () => {
    calls = [];
    const mockResult: FetchResult<string> = {
      ok: true,
      data: "harness_runs_total 3",
      status: 200,
      headers: new Headers(),
    };

    setFetch(makeMockSafeFetch(mockResult,) as Parameters<typeof setFetch>[0],);
    const result = await loadMetricsText(undefined,);

    expect(calls[0]!.url,).toBe("/api/v1/harness/metrics",);
    expect(result,).toEqual({ ok: true, data: "harness_runs_total 3", },);
  });
});
