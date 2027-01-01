// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { bm25ToScore, fuzzyScore, reciprocalRankFusion, RRF_K, } from "./rank";
import type { SearchHit, } from "./types";

function hit(id: string, score: number,): SearchHit<string> {
  return { id, score, source: "fts", payload: id, };
}

describe("search/rank (RRF fusion)", () => {
  it("ranks rows present in multiple lists first", () => {
    const fused = reciprocalRankFusion([[hit("a", 0.9,),], [hit("a", 0.8,), hit("b", 0.7,),],], 10,);
    expect(fused[0]?.id,).toBe("a",);
    expect(fused[0]?.source,).toBe("fused",);
    expect(fused.map((h,) => h.id),).toEqual(["a", "b",],);
  });

  it("caps at topK and sorts descending", () => {
    const fused = reciprocalRankFusion([[hit("a", 1,), hit("b", 1,), hit("c", 1,),],], 2,);
    expect(fused,).toHaveLength(2,);
    expect(fused[0]!.score,).toBeGreaterThanOrEqual(fused[1]!.score,);
  });

  it("scores stay within [0, 1]", () => {
    const fused = reciprocalRankFusion([[hit("a", 1,),], [hit("a", 1,),], [hit("a", 1,),],], 5,);
    for (const h of fused) { expect(h.score,).toBeLessThanOrEqual(1,); }
  });
});

describe("search/rank (fuzzyScore baseline)", () => {
  it("exact match scores 1 regardless of case", () => {
    expect(fuzzyScore("Tavern", "tavern",),).toBe(1,);
  });

  it("prefix hit outranks later substring hit", () => {
    expect(fuzzyScore("tav", "Tavern interior",),).toBeGreaterThan(fuzzyScore("tav", "Old tavern",),);
    expect(fuzzyScore("tav", "Tavern interior",),).toBeLessThan(1,);
  });

  it("no match and empty input score 0", () => {
    expect(fuzzyScore("xyz", "Tavern interior",),).toBe(0,);
    expect(fuzzyScore("", "Tavern",),).toBe(0,);
    expect(fuzzyScore("tav", "",),).toBe(0,);
  });
});

describe("bm25ToScore", () => {
  it("maps 0 to 0", () => {
    expect(bm25ToScore(0,),).toBe(0,);
  });

  it("clamps a negative rank to 0", () => {
    expect(bm25ToScore(-5,),).toBe(0,);
  });

  it("maps 1 to 0.5", () => {
    expect(bm25ToScore(1,),).toBe(0.5,);
  });

  it("stays in [0, 1) for huge ranks", () => {
    const huge = bm25ToScore(1_000_000,);
    expect(huge,).toBeGreaterThan(0.99,);
    expect(huge,).toBeLessThan(1,);
  });

  it("is strictly monotonic in the rank", () => {
    let prev = -1;
    for (const rank of [0, 0.5, 1, 2, 4, 8, 100,]) {
      const s = bm25ToScore(rank,);
      expect(s,).toBeGreaterThan(prev,);
      prev = s;
    }
  });
});

describe("RRF_K default constant", () => {
  it("is a positive damping constant", () => {
    expect(RRF_K,).toBeGreaterThan(0,);
  });

  it("a hit at the top of every list fuses to score 1", () => {
    const fused = reciprocalRankFusion([[hit("a", 1,),], [hit("a", 1,),],], 20, RRF_K,);
    expect(fused.length,).toBe(1,);
    expect(fused[0]!.score,).toBe(1,);
  });

  it("a hit in one of two lists scores exactly 0.5 under the default k", () => {
    // fused = 1/(k+1); denom = 2/(k+1) → 0.5 for any positive k.
    const fused = reciprocalRankFusion([[hit("a", 1,),], [hit("b", 1,),],], 20, RRF_K,);
    expect(fused.find((h,) => h.id === "a")!.score,).toBeCloseTo(0.5, 12,);
  });

  it("empty input fuses to an empty list", () => {
    expect(reciprocalRankFusion([], 20, RRF_K,),).toEqual([],);
    expect(reciprocalRankFusion([[], [],], 20, RRF_K,),).toEqual([],);
  });
});
