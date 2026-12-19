// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  type GradeCandidate,
  isLimitLabeledAttempt,
  limitLabelReason,
  nextRegradeMarkers,
  resolveGradeAuthority,
} from "./alias-grade-authority";

const now = "2026-12-05T12:00:00.000Z";

/** One grade row with overrides. */
function candidate(overrides: Partial<GradeCandidate> = {},): GradeCandidate {
  return {
    source: "observed",
    score: 0.8,
    observedAt: "2026-12-05T11:00:00.000Z",
    sampleCount: 10,
    rubricVersion: "v1",
    idempotencyKey: "grade:1",
    ...overrides,
  };
}

describe("alias grade authority", () => {
  test("classifies limit labels without retaining the message text", () => {
    expect(limitLabelReason({ reason: "429", },),).toBe("429",);
    expect(limitLabelReason({ errorMessage: "HTTP 429 quota exceeded", },),).toBe("429",);
    expect(limitLabelReason({ errorMessage: "token cap reached", },),).toBe("token-cap",);
    expect(limitLabelReason({ errorMessage: "generic failure", },),).toBeNull();
    expect(isLimitLabeledAttempt({ reason: "quota", },),).toBe(true,);
    expect(isLimitLabeledAttempt({},),).toBe(false,);
  });

  test("keeps benchmark > observed > shadow precedence and surfaces disagreement", () => {
    const result = resolveGradeAuthority([
      candidate({ source: "shadow", score: 0.9, },),
      candidate({ source: "observed", score: 0.95, },),
      candidate({ source: "benchmark", score: 0.7, },),
    ], { now, },);

    expect(result.basis,).toBe("benchmark",);
    expect(result.considered,).toEqual(["benchmark", "observed", "shadow",],);
    expect(result.disagreement,).toEqual({ high: "benchmark", low: "observed", delta: 0.25, },);
  });

  test("excludes limit-labelled candidates without mutating inputs", () => {
    const limited = candidate({ source: "benchmark", score: 1, limitLabeled: true, },);
    const before = JSON.stringify(limited,);
    const result = resolveGradeAuthority([limited, candidate({ source: "shadow", score: 0.6, },),], { now, },);

    expect(result.excluded,).toBe(1,);
    expect(result.basis,).toBe("shadow",);
    expect(JSON.stringify(limited,),).toBe(before,);
  });

  test("regrade markers are distinct and leave the previous row untouched", () => {
    const previous = { rubricVersion: "v1", idempotencyKey: "grade:1", };
    const next = nextRegradeMarkers(previous,);

    expect(next.rubricVersion,).not.toBe(previous.rubricVersion,);
    expect(next.idempotencyKey,).not.toBe(previous.idempotencyKey,);
    expect(previous,).toEqual({ rubricVersion: "v1", idempotencyKey: "grade:1", },);
  });
});
