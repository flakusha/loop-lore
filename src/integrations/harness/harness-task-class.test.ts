// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Pure verdict tests for the declared task-class gate. */
import { describe, expect, it, } from "bun:test";
import { freeReviewFloor, tierVerdictForTaskClass, } from "./harness-task-class";

describe("tierVerdictForTaskClass", () => {
  it("selects the good pool for review and planning", () => {
    for (const taskClass of ["review", "planning",] as const) {
      expect(tierVerdictForTaskClass(taskClass,),).toEqual({ kind: "good", taskClass, },);
    }
  });

  it("keeps a non-review class on the fast pool", () => {
    expect(tierVerdictForTaskClass("mechanical",),).toEqual({ kind: "fast", taskClass: "mechanical", },);
  });

  it("defers to the existing default when no class is declared", () => {
    expect(tierVerdictForTaskClass(undefined,),).toEqual({ kind: "unspecified", },);
  });
});

describe("freeReviewFloor", () => {
  const evidence = { confidence: 0.8, sampleCount: 10, };

  it("denies free review and grading by default", () => {
    for (const taskClass of ["review", "grading",] as const) {
      expect(freeReviewFloor(taskClass, true, undefined,),).toEqual({
        kind: "denied",
        taskClass,
        reason: "free_review_default_off",
      },);
    }
  });

  it("admits only with evidence clearing both floors", () => {
    expect(freeReviewFloor("review", true, evidence,),).toEqual({ kind: "admitted", taskClass: "review", evidence, },);
  });

  it("denies when confidence or samples fall short", () => {
    expect(freeReviewFloor("review", true, { confidence: 0.49, sampleCount: 10, },),).toMatchObject({
      kind: "denied",
    },);

    expect(freeReviewFloor("review", true, { confidence: 0.8, sampleCount: 4, },),).toMatchObject({ kind: "denied", },);
  });

  it("stays off for grading with samples but no usable confidence", () => {
    expect(freeReviewFloor("grading", true, { confidence: Number.NaN, sampleCount: 100, },),).toMatchObject({
      kind: "denied",
      reason: "free_review_default_off",
    },);
  });

  it("leaves paid models and non-review classes alone", () => {
    expect(freeReviewFloor("review", false, undefined,),).toEqual({ kind: "not-applicable", },);
    expect(freeReviewFloor("review", null, undefined,),).toEqual({ kind: "not-applicable", },);
    expect(freeReviewFloor("planning", true, undefined,),).toEqual({ kind: "not-applicable", },);
    expect(freeReviewFloor(undefined, true, undefined,),).toEqual({ kind: "not-applicable", },);
  });
});
