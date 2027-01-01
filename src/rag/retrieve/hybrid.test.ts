// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { fuseCandidates, } from "./hybrid";

describe("fuseCandidates", () => {
  test("weighted fusion normalizes each list before weighting", () => {
    const fused = fuseCandidates(
      [{ chunkId: "b", score: 1, }, { chunkId: "a", score: 0.5, },],
      [{ chunkId: "a", score: 0.2, },],
    );

    expect(fused.map((candidate,) => candidate.chunkId),).toEqual(["a", "b",],);
    expect(fused[0]!.score,).toBeCloseTo(0.85, 6,);
    expect(fused[0]!.cosineScore,).toBeCloseTo(0.2, 6,);
    expect(fused[0]!.lexicalScore,).toBeCloseTo(0.5, 6,);
  });

  test("rrf rewards documents found by both retrievers and normalizes to 1", () => {
    const fused = fuseCandidates(
      [{ chunkId: "a", score: 2, }, { chunkId: "b", score: 1, },],
      [{ chunkId: "b", score: 9, },],
      { mode: "rrf", },
    );

    expect(fused[0]!.chunkId,).toBe("b",);
    expect(fused[0]!.score,).toBe(1,);
    expect(fused.every((candidate,) => candidate.score <= 1),).toBe(true,);
  });

  test("ties break by chunk id and topK caps the result", () => {
    const fused = fuseCandidates(
      [{ chunkId: "z", score: 1, }, { chunkId: "a", score: 1, },],
      [],
      { topK: 1, },
    );

    expect(fused.map((candidate,) => candidate.chunkId),).toEqual(["a",],);
  });
});
