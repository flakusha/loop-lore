// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shadow-grading pane: canonical load, refusal, truncation marker, row
 * formatting/escaping and no write keys. Resource contract: the fetch seam is
 * restored after every test; no ports, no subprocess, no DB.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { type GradingRunRow, loadGradingRuns, setFetch, } from "./api";
import { formatGradingRow, HarnessGrading, } from "./harness-grading";

const ROW: GradingRunRow = {
  kind: "shadow",
  status: "completed",
  rubricVersion: "v1",
  windowStart: "2026-01-01T00:00:00.000Z",
  windowEnd: "2026-01-02T00:00:00.000Z",
  startedAt: "2026-01-02T00:01:00.000Z",
  finishedAt: "2026-01-02T00:02:00.000Z",
  stats: { observations: 10, skipped: 1, groups: 2, characteristics: 3, },
};

const NO_STATS: GradingRunRow = {
  ...ROW,
  status: "failed",
  startedAt: null,
  stats: { observations: null, skipped: null, groups: null, characteristics: null, },
};

const VIEW_BODY = {
  rows: [ROW, NO_STATS,],
  totalRows: 2,
  truncated: false,
  sinceIso: "2026-01-01T00:00:00.000Z",
  untilIso: "2026-01-01T00:02:00.000Z",
};

interface Call {
  path: string;
  search: string;
  method: string;
}

/** Answer grading GETs from the fixture, recording path, query and method. */
function route(body: unknown,): Call[] {
  const calls: Call[] = [];
  const fetchStub = async (url: string, opts?: SafeFetchOptions,) => {
    const parsed = new URL(url, "http://localhost",);
    calls.push({ path: parsed.pathname, search: parsed.search, method: opts?.method ?? "GET", },);
    return { ok: true, data: body, status: 200, headers: new Headers(), } as FetchResult<unknown>;
  };

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
  return calls;
}

/** A fetch stub that refuses every grading read. */
function refuse(): void {
  const fetchStub = async () =>
    ({
      ok: false,
      error: new Error("forbidden",),
      status: 403,
      headers: new Headers(),
    }) as FetchResult<unknown>;

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
}

afterEach(() => {
  setFetch(safeFetch,);
},);

describe("HarnessGrading", () => {
  it("loads the canonical endpoint, keeps rows and renders the summary", async () => {
    const calls = route({ ...VIEW_BODY, truncated: true, },);
    const pane = new HarnessGrading();

    await pane.load("tok",);

    expect(calls[0],).toEqual({ path: "/api/v1/admin/grading/runs", search: "?limit=50", method: "GET", },);
    expect(pane.getItems(),).toEqual([ROW, NO_STATS,],);
    const rows = pane.render(80, true,).join("\n",);
    expect(rows,).toContain("Grading ←",);
    expect(rows,).toContain("completed 1/2  observations 10  (partial: scan cap reached)",);
    expect(rows,).toContain("rubric v1  obs 10  chars 3",);
    expect(rows,).toContain("started unknown",);
    expect(rows,).toContain("[Tab] switch list",);
  });

  it("reports a refusal as no rows with an error message", async () => {
    refuse();
    const pane = new HarnessGrading();

    await pane.load("tok",);

    expect(pane.hasItems(),).toBe(false,);
    expect(pane.loadError(),).toBe("admin only",);
    expect(pane.render(60, true,),).toEqual([],);
  });

  it("treats a malformed rows field as an empty page", async () => {
    route({ rows: "not-an-array", truncated: true, },);
    const pane = new HarnessGrading();

    await pane.load("tok",);

    expect(pane.getItems(),).toEqual([],);
    expect(pane.hasItems(),).toBe(false,);
  });

  it("drives no writes from pane keys", async () => {
    route(VIEW_BODY,);
    const pane = new HarnessGrading();
    await pane.load("tok",);
    const calls = route(VIEW_BODY,);
    const before = pane.getItems();

    for (const key of ["a", "d", "x", "e", "n", "\r", "\n", "j", "k",]) {
      pane.handleInput(key,);
    }

    expect(calls,).toEqual([],);
    expect(pane.getItems(),).toBe(before,);
  });

  it("escapes braces and renders null stats as unknown", () => {
    const line = formatGradingRow({
      ...NO_STATS,
      status: "{evil}",
      stats: { observations: null, skipped: null, groups: null, characteristics: null, },
    },);

    expect(line,).toContain("{open}evil{close}",);
    expect(line,).not.toContain("{evil}",);
    expect(line,).toContain("obs unknown  chars unknown  started unknown",);
  });
});

describe("loadGradingRuns", () => {
  it("reads the grading endpoint with limit=50 and passes the body through", async () => {
    const calls = route(VIEW_BODY,);

    const result = await loadGradingRuns("tok",);

    expect(calls[0],).toEqual({ path: "/api/v1/admin/grading/runs", search: "?limit=50", method: "GET", },);
    expect(result,).toEqual({ ok: true, data: VIEW_BODY, },);
  });
});
