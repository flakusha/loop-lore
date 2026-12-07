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
  return { harnessReportRows: [], loadingHarnessReports: false, harnessReportsError: "", };
}

describe("loadHarnessReports", () => {
  test("decodes the canonical report list into rows", async () => {
    handler = async () => Response.json({ items: [REPORT,], total: 1, },);
    const s = state();
    await harnessReports.loadHarnessReports.call(s,);

    expect(s.harnessReportRows,).toEqual([REPORT,],);
    expect(s.harnessReportsError,).toBe("",);
    expect(s.loadingHarnessReports,).toBe(false,);
    expect(calls,).toEqual(["/api/v1/harness/reports?limit=50",],);
  });

  test("a shape mismatch clears stale rows and shows the shape error", async () => {
    handler = async () => Response.json({ items: "not-a-list", total: 1, },);
    const s = state();
    s.harnessReportRows = [REPORT,];
    await harnessReports.loadHarnessReports.call(s,);

    expect(s.harnessReportRows,).toEqual([],);
    expect(s.harnessReportsError,).not.toBe("",);
    expect(s.loadingHarnessReports,).toBe(false,);
  });
});
