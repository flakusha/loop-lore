// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * buildReport output policy: every PASS stays empty except the coverage
 * table; failures keep the existing clipped-output contract.
 */
import { describe, expect, test, } from "bun:test";
import { MAX_OUTPUT_CHARS, } from "./config.mjs";
import { buildReport, } from "./report.mjs";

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
