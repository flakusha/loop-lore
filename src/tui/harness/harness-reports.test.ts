// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the read-only tooling reports pane. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch, } from "./api-fetch";
import type { ReportRow, } from "./api-types";
import { formatReportRow, HarnessReports, } from "./harness-reports";

const realFetch = safeFetch;

/** Resolve a typed fetch result so the pane under test sees a stable shape. */
function ok<T,>(data: T,): Promise<FetchResult<T>> {
  return Promise.resolve({ ok: true, data, status: 200, headers: new Headers(), },);
}

const REPORT: ReportRow = {
  id: "r-1",
  ts: "2026-12-11T12:00:00Z",
  source: "exec_provider",
  category: "tool_failure",
  tool: "git",
  attempt: 1,
  max_attempts: 3,
  detail: "  command failed   with exit 1  ",
  duration_ms: 120,
  profile: "omp-main",
  branch: "dev",
  git_sha: "abc123",
  instance_id: "inst-1",
  dedupe_key: "k1",
  count: 2,
  last_seen: "2026-12-11T12:00:01Z",
};

afterEach(() => {
  setFetch(realFetch as never,);
},);

describe("formatReportRow", () => {
  it("renders compact ts/source/category/tool/count/detail", () => {
    const row = formatReportRow(REPORT,);
    expect(row,).toContain("2026-12-11T12:00:00Z",);
    expect(row,).toContain("exec_provider/tool_failure",);
    expect(row,).toContain("git",);
    expect(row,).toContain("x2",);
    expect(row,).toContain("command failed with exit 1",);
  });
});

describe("HarnessReports", () => {
  it("loads and renders report rows", async () => {
    setFetch(<T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      expect(url,).toContain("/api/v1/harness/reports?limit=50",);
      return ok({ items: [REPORT,], total: 1, } as T,);
    },);

    const pane = new HarnessReports();
    await pane.load("tok",);

    expect(pane.hasItems(),).toBe(true,);
    expect(pane.getItems(),).toHaveLength(1,);
    const rendered = pane.render(120, false,).join("\n",);
    expect(rendered,).toContain("Reports",);
    expect(rendered,).toContain("git",);
    expect(rendered,).toContain("[Tab] switch list",);
  });

  it("surfaces a load error when empty", async () => {
    setFetch(<T,>(_url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      return Promise.resolve({
        ok: false,
        error: new Error("boom",),
        status: 500,
        headers: new Headers(),
      } as unknown as FetchResult<T>,);
    },);

    const pane = new HarnessReports();
    await pane.load("tok",);

    expect(pane.hasItems(),).toBe(false,);
    expect(pane.loadError(),).toBe("boom",);
    expect(pane.render(80, false,),).toEqual([],);
  });

  it("pages and cycles filters through the server query", async () => {
    const searches: string[] = [];
    setFetch(<T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      searches.push(new URL(url,).search,);
      return ok({ items: [], total: 120, } as T,);
    },);

    const pane = new HarnessReports();
    await pane.load("tok",);
    expect(searches[0],).toBe("?limit=50",);

    pane.handleInput("f",);
    await new Promise((resolve,) => setTimeout(resolve, 0,));
    expect(searches[1],).toBe("?limit=50&source=assistant",);

    pane.handleInput("n",);
    await new Promise((resolve,) => setTimeout(resolve, 0,));
    expect(searches[2],).toBe("?limit=50&offset=50&source=assistant",);

    // A filtered, empty page still renders (and keeps the pane reachable).
    expect(pane.render(80, false,).join("\n",),).toContain("no reports on this page",);
  });

  it("keeps rendering on malformed non-array items", async () => {
    setFetch(<T,>(_url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      return ok({ items: undefined, total: 0, } as unknown as T,);
    },);

    const pane = new HarnessReports();
    await pane.load("tok",);

    expect(pane.hasItems(),).toBe(false,);
    expect(pane.render(80, false,),).toEqual([],);
  });
});
