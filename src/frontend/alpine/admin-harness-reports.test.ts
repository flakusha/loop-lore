// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tooling reports section: the canonical list decodes into rows, and a shape
 * mismatch clears stale rows — an operator must never see an old list.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  harnessReports,
  type HarnessReportsState,
} from "./admin-harness-reports";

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

const EN = JSON.parse(
  readFileSync(join(import.meta.dir, "../../public/locales/en.json",), "utf8",),
) as Record<string, unknown>;

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  globalState.apiFetch = (url, opts,) => {
    calls.push(url,);
    return handler(url, opts,);
  };

  globalState.showToast = () => {};
  localeHost.__localeStrings = EN;
},);

afterEach(() => {
  globalState.apiFetch = originalFetch;
  globalState.showToast = originalToast;
  localeHost.__localeStrings = originalLocale;
},);

/** One wire row, exact field names from GET /harness/reports. */
const REPORT = {
  id: "rpt-1",
  ts: "2026-12-07T00:00:00.000Z",
  source: "harness",
  category: "spawn",
  tool: "omp",
  attempt: 1,
  max_attempts: 3,
  detail: "binary missing",
  duration_ms: 12,
  profile: "omp-main",
  branch: "dev",
  git_sha: "abc123",
  instance_id: "local",
  dedupe_key: "spawn:omp",
  count: 2,
  last_seen: "2026-12-07T00:00:01.000Z",
};

function state(): HarnessReportsState {
  return {
    harnessReportRows: [],
    harnessReportsTotal: 0,
    harnessReportsOffset: 0,
    harnessReportsPageSize: 50,
    harnessReportsSource: "",
    harnessReportsCategory: "",
    harnessReportsTool: "",
    harnessReportsDedupeKey: "",
    loadingHarnessReports: false,
    harnessReportsError: "",
  };
}

/** Plain state plus a loader bound to it, for the paging methods. */
function slice(): HarnessReportsState & { loadHarnessReports(): Promise<void> } {
  const s = state();
  return Object.assign(s, { loadHarnessReports: () => harnessReports.loadHarnessReports.call(s,), },);
}

describe("loadHarnessReports", () => {
  test("decodes the canonical report list into rows", async () => {
    handler = async () => Response.json({ items: [REPORT,], total: 1, },);
    const s = state();
    await harnessReports.loadHarnessReports.call(s,);

    expect(s.harnessReportRows,).toEqual([REPORT,],);
    expect(s.harnessReportsError,).toBe("",);
    expect(s.loadingHarnessReports,).toBe(false,);
    expect(calls,).toEqual(["/api/v1/harness/reports?limit=50&offset=0",],);
    expect(s.harnessReportsTotal,).toBe(1,);
  });

  test("a shape mismatch clears stale rows and shows the shape error", async () => {
    handler = async () => Response.json({ items: "not-a-list", total: 1, },);
    const s = state();
    s.harnessReportRows = [REPORT,];
    await harnessReports.loadHarnessReports.call(s,);

    expect(s.harnessReportRows,).toEqual([],);
    expect(s.harnessReportsError,).not.toBe("",);
    expect(s.loadingHarnessReports,).toBe(false,);
    expect(s.harnessReportsTotal,).toBe(0,);
  });

  test("secondary wire fields survive the canonical decode", async () => {
    handler = async () => Response.json({ items: [REPORT,], total: 1, },);
    const s = state();
    await harnessReports.loadHarnessReports.call(s,);

    const row = s.harnessReportRows[0];
    expect(row?.profile,).toBe("omp-main",);
    expect(row?.branch,).toBe("dev",);
    expect(row?.git_sha,).toBe("abc123",);
    expect(row?.attempt,).toBe(1,);
    expect(row?.max_attempts,).toBe(3,);
    expect(row?.duration_ms,).toBe(12,);
    expect(row?.dedupe_key,).toBe("spawn:omp",);
    expect(row?.last_seen,).toBe("2026-12-07T00:00:01.000Z",);
  });

  test("Prev/Next move the offset and re-fetch through the same decode path", async () => {
    handler = async () => Response.json({ items: [REPORT,], total: 120, },);
    const s = slice();

    await harnessReports.nextHarnessReports.call(s,);
    expect(s.harnessReportsOffset,).toBe(50,);
    expect(calls,).toEqual(["/api/v1/harness/reports?limit=50&offset=50",],);
    expect(s.harnessReportsTotal,).toBe(120,);
    expect(s.harnessReportRows,).toEqual([REPORT,],);

    await harnessReports.prevHarnessReports.call(s,);
    expect(s.harnessReportsOffset,).toBe(0,);
    expect(calls[1],).toBe("/api/v1/harness/reports?limit=50&offset=0",);

    await harnessReports.prevHarnessReports.call(s,);
    expect(s.harnessReportsOffset,).toBe(0,);
    expect(calls[2],).toBe("/api/v1/harness/reports?limit=50&offset=0",);
  });

  test("filters are appended to the query with encoded values", async () => {
    handler = async () => Response.json({ items: [REPORT,], total: 1, },);
    const s = state();
    s.harnessReportsSource = "harness";
    s.harnessReportsCategory = "spawn";
    s.harnessReportsTool = "omp";
    s.harnessReportsDedupeKey = "spawn:omp/x";

    await harnessReports.loadHarnessReports.call(s,);

    expect(calls,).toEqual([
      "/api/v1/harness/reports?limit=50&offset=0&source=harness&category=spawn&tool=omp&dedupe_key=spawn%3Aomp%2Fx",
    ],);

    expect(s.harnessReportRows,).toEqual([REPORT,],);
  });

  test("changing a filter resets the offset and re-fetches", async () => {
    handler = async () => Response.json({ items: [REPORT,], total: 120, },);
    const s = slice();
    s.harnessReportsOffset = 50;
    s.harnessReportsSource = "harness";

    await harnessReports.refreshHarnessReports.call(s,);

    expect(s.harnessReportsOffset,).toBe(0,);
    expect(calls,).toEqual(["/api/v1/harness/reports?limit=50&offset=0&source=harness",],);
    expect(s.harnessReportRows,).toEqual([REPORT,],);
  });

  test("clearing a filter drops its query param and resets the offset", async () => {
    handler = async () => Response.json({ items: [REPORT,], total: 1, },);
    const s = slice();
    s.harnessReportsSource = "harness";
    s.harnessReportsOffset = 50;

    await harnessReports.refreshHarnessReports.call(s,);
    expect(calls[0],).toBe("/api/v1/harness/reports?limit=50&offset=0&source=harness",);

    s.harnessReportsSource = "";
    s.harnessReportsOffset = 50;
    await harnessReports.refreshHarnessReports.call(s,);

    expect(calls[1],).toBe("/api/v1/harness/reports?limit=50&offset=0",);
    expect(s.harnessReportsOffset,).toBe(0,);
  });
});
