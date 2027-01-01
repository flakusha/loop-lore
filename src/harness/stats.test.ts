// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { rollupStats, } from "./stats";
import type { HarnessRunRecord, } from "./types";

function record(overrides: Partial<HarnessRunRecord> = {},): HarnessRunRecord {
  return {
    runId: "run-1",
    ts: "2026-01-01T00:00:00.000Z",
    runMs: 100,
    task: "task",
    taskType: "chat",
    model: "model-a",
    tools: [],
    toolCount: 0,
    pattern: "direct",
    patternDetail: "",
    result: "ok",
    error: null,
    toolingGap: null,
    costUsd: null,
    tokensIn: 10,
    tokensOut: 5,
    branch: null,
    pid: null,
    gitSha: null,
    msg: null,
    turnId: null,
    ...overrides,
  };
}

describe("rollupStats", () => {
  test("an empty window rolls up to all-zero totals and empty breakdowns", () => {
    const stats = rollupStats([],);
    expect(stats.totals,).toEqual({
      runs: 0,
      failures: 0,
      costUsd: 0,
      tokensIn: 0,
      tokensOut: 0,
      avgMs: 0,
    },);

    expect(stats.byModel,).toEqual([],);
    expect(stats.byTaskType,).toEqual([],);
    expect(stats.byPattern,).toEqual([],);
    expect(stats.toolingGaps,).toEqual([],);
  });

  test("non-ok results count as failures and avgMs is the rounded mean duration", () => {
    const stats = rollupStats([
      record({ runMs: 100, result: "ok", },),
      record({ runId: "run-2", runMs: 301, result: "timeout", },),
      record({ runId: "run-3", runMs: 100, result: "error", },),
    ],);

    expect(stats.totals.runs,).toBe(3,);
    expect(stats.totals.failures,).toBe(2,);
    // (100 + 301 + 100) / 3 = 167 exactly.
    expect(stats.totals.avgMs,).toBe(167,);
    expect(stats.totals.tokensIn,).toBe(30,);
    expect(stats.totals.tokensOut,).toBe(15,);
  });

  test("null cost contributes nothing and cost is rounded once on the accumulated sum", () => {
    const stats = rollupStats([
      record({ costUsd: 0.00004, },),
      record({ runId: "run-2", costUsd: 0.00004, },),
      record({ runId: "run-3", costUsd: null, },),
    ],);

    // Two sub-$0.00005 costs must not each round away to zero before summing.
    expect(stats.totals.costUsd,).toBe(0.0001,);
    expect(stats.byModel[0]?.costUsd,).toBe(0.0001,);
  });

  test("empty model and pattern bucket under placeholder names; blank tooling gaps are dropped", () => {
    const stats = rollupStats([
      record({ model: "", pattern: "", toolingGap: "", },),
      record({ runId: "run-2", model: "", pattern: "", toolingGap: null, },),
      record({ runId: "run-3", toolingGap: "missing-shell", },),
    ],);

    expect(stats.byModel.map((m,) => m.model),).toContain("(unknown)",);
    expect(stats.byModel.find((m,) => m.model === "(unknown)")?.runs,).toBe(2,);
    expect(stats.byPattern.map((p,) => p.pattern),).toContain("(none)",);
    expect(stats.toolingGaps,).toEqual([{ toolingGap: "missing-shell", count: 1, },],);
  });

  test("breakdowns sort by runs descending, then name ascending on ties", () => {
    const stats = rollupStats([
      record({ model: "zeta", pattern: "b-pattern", taskType: "aux", },),
      record({ runId: "run-2", model: "alpha", pattern: "a-pattern", taskType: "aux", },),
      record({ runId: "run-3", model: "alpha", pattern: "a-pattern", taskType: "chat", },),
    ],);

    expect(stats.byModel.map((m,) => [m.model, m.runs,]),).toEqual([
      ["alpha", 2,],
      ["zeta", 1,],
    ],);

    expect(stats.byPattern.map((p,) => p.pattern),).toEqual(["a-pattern", "b-pattern",],);
    expect(stats.byTaskType.map((t,) => t.taskType),).toEqual(["aux", "chat",],);
    // Task-type average uses only that type runs (both 100ms here).
    expect(stats.byTaskType[0]?.avgMs,).toBe(100,);
  });
});
