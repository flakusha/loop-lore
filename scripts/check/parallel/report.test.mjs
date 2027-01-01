// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * buildReport output policy: every PASS stays empty except the coverage
 * table; failures keep the existing clipped-output contract.
 */
import { describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, } from "node:fs";
import path from "node:path";
import { readPersistedDigest, } from "../../../src/check/digest-store";
import { MAX_OUTPUT_CHARS, PROJECT_ROOT, } from "./config.mjs";
import { buildReport, persistReportDigest, } from "./report.mjs";

const TABLE = "| module | line % | lines hit / total | floor | status |";
const COVERAGE = "coverage - per-module line %";

function gate(name, passed, output,) {
  return {
    name,
    command: "test",
    passed,
    skipped: false,
    advisory: false,
    timedOut: false,
    exitCode: passed ? 0 : 1,
    durationMs: 1,
    output,
  };
}

function report(checks,) {
  return buildReport({
    checks,
    exitCode: 0,
    gpgPrecheck: null,
    nonBlocking: {},
  },).checks;
}

function summary(checks,) {
  return buildReport({
    checks,
    exitCode: 0,
    gpgPrecheck: null,
    nonBlocking: {},
  },).summary;
}

describe("buildReport output policy", () => {
  test("a passing coverage gate keeps its table and is not marked truncated", () => {
    const [check,] = report([
      gate(COVERAGE, true, `banner\n${TABLE}\n| gc | 85.7% | 54/63 | 80% | ok |\n`,),
    ],);
    expect(check.output,).toContain(TABLE,);
    expect(check.truncated,).toBe(false,);
  });

  test("a long passing coverage table is clipped and marked truncated", () => {
    const [check,] = report([gate(COVERAGE, true, `${TABLE}\n${"x".repeat(MAX_OUTPUT_CHARS,)}`,),],);
    expect(check.output,).toContain("chars elided",);
    expect(check.truncated,).toBe(true,);
  });

  test("a passing non-coverage gate still stores null output", () => {
    const [check,] = report([gate("format - dprint", true, TABLE,),],);
    expect(check.output,).toBe(null,);
    expect(check.truncated,).toBe(false,);
  });

  test("failing gates still clip output and mark truncation", () => {
    const long = "y".repeat(MAX_OUTPUT_CHARS + 10,);
    const [plain, coverage,] = report([
      gate("format - dprint", false, long,),
      gate(COVERAGE, false, long,),
    ],);
    for (const check of [plain, coverage,]) {
      expect(check.output,).toContain("chars elided",);
      expect(check.truncated,).toBe(true,);
    }
  });
});

describe("report digest persistence", () => {
  test("persistReportDigest writes a lookupable digest keyed by runId and latest", () => {
    const tmpRoot = path.join(PROJECT_ROOT, ".tmp",);
    mkdirSync(tmpRoot, { recursive: true, },);
    const dir = mkdtempSync(path.join(tmpRoot, "report-digest-",),);
    try {
      const report = buildReport({
        checks: [gate("ok gate", true, "",), gate("lint - eslint", false, "boom output",),],
        exitCode: 1,
        gpgPrecheck: null,
        nonBlocking: {},
      },);
      persistReportDigest(report, dir,);

      const latest = readPersistedDigest(dir,);
      expect(latest.status,).toBe("ok",);
      if (latest.status === "ok") {
        expect(latest.digest.source.runId,).toBe(report.runId,);
        expect(latest.digest.counts,).toEqual({
          total: 2,
          passed: 1,
          skipped: 0,
          advisory: 0,
          failed: 1,
        },);
        expect(latest.digest.failedGateIds,).toEqual(["lint - eslint",],);
        expect(latest.digest.failedGates[0]?.diagnostic,).toBe("boom output",);
      }

      const exact = readPersistedDigest(dir, { runId: report.runId, },);
      expect(exact.status,).toBe("ok",);
      expect(readPersistedDigest(dir, { runId: "missing", },).status,).toBe("not_found",);
    } finally {
      rmSync(dir, { recursive: true, force: true, },);
    }
  });

  test("persistReportDigest is best-effort and never throws on a malformed report", () => {
    const tmpRoot = path.join(PROJECT_ROOT, ".tmp",);
    mkdirSync(tmpRoot, { recursive: true, },);
    const dir = mkdtempSync(path.join(tmpRoot, "report-digest-bad-",),);
    try {
      expect(() => persistReportDigest({ bad: true, }, dir,)).not.toThrow();
      expect(readPersistedDigest(dir,).status,).toBe("not_found",);
    } finally {
      rmSync(dir, { recursive: true, force: true, },);
    }
  });
});

describe("buildReport failing set", () => {
  test("failedGates lists failing gate names sorted, excluding pass/skip/advisory", () => {
    const failed = { ...gate("zebra", false, "boom",), };
    const failedEarly = { ...gate("alpha", false, "bang",), };
    const skipped = { ...gate("skipped gate", false, "",), skipped: true, };
    const advisory = { ...gate("advisory gate", false, "",), advisory: true, };
    const passing = gate("ok gate", true, "",);
    const result = summary([failed, skipped, advisory, passing, failedEarly,],);
    expect(result.failed,).toBe(2,);
    expect(result.failedGates,).toEqual(["alpha", "zebra",],);
  });

  test("failedGates is empty on a clean run", () => {
    expect(summary([gate("ok gate", true, "",),],).failedGates,).toEqual([],);
  });
});
