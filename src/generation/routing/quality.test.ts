// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  boardQualityScores,
  compareCandidateQuality,
  qualityScoreFor,
} from "./quality";

describe("board quality scores", () => {
  test("normalizes percent rows and matches board subjects to provider ids", () => {
    const scores = boardQualityScores([
      { subject_key: "hf:meta/GLM-5", value: 73.5, unit: "percent", },
      { subject_key: "hf:gpt-oss", value: 0.42, unit: null, },
      { subject_key: "hf:bad", value: Number.NaN, unit: "percent", },
    ],);

    expect(qualityScoreFor(scores, "zai/glm-5",),).toBeCloseTo(0.735,);
    expect(qualityScoreFor(scores, "zai/gpt-oss",),).toBe(0.42,);
    expect(qualityScoreFor(scores, "hf:bad",),).toBeUndefined();
    expect(qualityScoreFor(scores, "never-seen",),).toBeUndefined();
  });

  test("unknown scores use the prior and keep input order on ties", () => {
    expect(compareCandidateQuality(0.9, undefined,),).toBeLessThan(0,);
    expect(compareCandidateQuality(undefined, 0.2,),).toBeLessThan(0,);
    expect(compareCandidateQuality(0.2, undefined,),).toBeGreaterThan(0,);
    expect(compareCandidateQuality(undefined, undefined,),).toBe(0,);
    expect(compareCandidateQuality(undefined, 0.5,),).toBe(0,);
  });
});
