// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Baseline, FixtureResult, } from "./score";
import { diffBaseline, reportMetrics, scoreFixture, scoreTask, } from "./score";

describe("scoreFixture", () => {
  test("matches only an exact non-null label", () => {
    expect(scoreFixture("nsfw", "nsfw",),).toBe(true,);
    expect(scoreFixture("nsfw", "safe",),).toBe(false,);
    expect(scoreFixture("nsfw", "NSFW",),).toBe(false,);
    expect(scoreFixture("nsfw", null,),).toBe(false,);
  });

  test("handles empty expected labels without treating null as a match", () => {
    expect(scoreFixture("", "",),).toBe(true,);
    expect(scoreFixture("", null,),).toBe(false,);
  });
});

describe("scoreTask", () => {
  test("aggregates an empty corpus to zeroes", () => {
    expect(scoreTask("intent", [],),).toEqual({
      task: "intent",
      total: 0,
      correct: 0,
      parseNull: 0,
    },);
  });

  test("counts correct labels and null parses separately", () => {
    const results: FixtureResult[] = [
      { expected: "a", actual: "a", },
      { expected: "a", actual: "b", },
      { expected: "a", actual: null, },
      { expected: "b", actual: "b", },
      { expected: "b", actual: null, },
    ];

    expect(scoreTask("transition", results,),).toEqual({
      task: "transition",
      total: 5,
      correct: 2,
      parseNull: 2,
    },);
  });
});

describe("reportMetrics", () => {
  test("reports zero rates for an empty corpus", () => {
    expect(reportMetrics({ task: "memory", total: 0, correct: 0, parseNull: 0, },),).toEqual({
      accuracy: 0,
      parseNullRate: 0,
    },);
  });

  test("reports fractions for partial and all-null corpora", () => {
    expect(reportMetrics({ task: "memory", total: 4, correct: 3, parseNull: 1, },),).toEqual({
      accuracy: 0.75,
      parseNullRate: 0.25,
    },);

    expect(reportMetrics({ task: "memory", total: 2, correct: 0, parseNull: 2, },),).toEqual({
      accuracy: 0,
      parseNullRate: 1,
    },);
  });
});

describe("diffBaseline", () => {
  test("reports accuracy drops and parse-null increases in report order", () => {
    const baseline: Baseline = {
      intent: { accuracy: 0.9, parseNullRate: 0.05, },
      transition: { accuracy: 0.7, parseNullRate: 0.2, },
      nsfw: { accuracy: 0.9, parseNullRate: 0.1, },
    };

    const regressions = diffBaseline([
      // Improved: skipped.
      { task: "intent", total: 10, correct: 10, parseNull: 0, },
      // Accuracy drop only.
      { task: "transition", total: 10, correct: 6, parseNull: 1, },
      // Both regressions for one task.
      { task: "nsfw", total: 10, correct: 8, parseNull: 3, },
      // Absent from the baseline: skipped.
      { task: "prompt-improve", total: 5, correct: 0, parseNull: 5, },
    ], baseline,);

    expect(regressions,).toEqual([
      { task: "transition", kind: "accuracy-drop", baseline: 0.7, current: 0.6, },
      { task: "nsfw", kind: "accuracy-drop", baseline: 0.9, current: 0.8, },
      { task: "nsfw", kind: "parse-null-increase", baseline: 0.1, current: 0.3, },
    ],);
  });

  test("does not flag equal rates or zero-rate boundaries", () => {
    const baseline: Baseline = { intent: { accuracy: 0.5, parseNullRate: 0.25, }, };
    expect(
      diffBaseline([{ task: "intent", total: 4, correct: 2, parseNull: 1, },], baseline,),
    ).toEqual([],);

    // Empty corpus yields 0/0 rates: not a regression against a zero baseline.
    const zeroBaseline: Baseline = { intent: { accuracy: 0, parseNullRate: 0, }, };
    expect(
      diffBaseline([{ task: "intent", total: 0, correct: 0, parseNull: 0, },], zeroBaseline,),
    ).toEqual([],);
  });

  test("returns an empty list for empty reports", () => {
    expect(diffBaseline([], { intent: { accuracy: 1, parseNullRate: 0, }, },),).toEqual([],);
  });
});
