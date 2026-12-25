// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import type { RepetitionDetectionConfig, } from "../types";
import { detectPatterns, } from "./ngrams";
import { computeRepetitionScore, } from "./score";

const BASE_CONFIG: RepetitionDetectionConfig = {
  enabled: true,
  minChars: 0,
  maxSimilarity: 1,
  windowSize: 30,
  minRepetitions: 2,
  autoCancel: false,
};

// ── detectPatterns ───────────────────────────────────────────

describe("detectPatterns", () => {
  it("returns no patterns for an empty string", () => {
    expect(detectPatterns("", BASE_CONFIG,),).toEqual([],);
  });

  it("returns no patterns for text shorter than one n-gram", () => {
    expect(detectPatterns("short", BASE_CONFIG,),).toEqual([],);
  });

  it("returns no patterns when nothing repeats", () => {
    // Every 10-char window is distinct.
    const text = "abcdefghijklmnopqrstuvwxyz0123";
    expect(detectPatterns(text, BASE_CONFIG,),).toEqual([],);
  });

  it("detects a repeated n-gram with its count, positions and similarity", () => {
    // "abcdefghij" at 0 and 15: gap 15, windowSize 30 → 1 - 15/30 = 0.5.
    const text = "abcdefghijzzzzzabcdefghij";
    const patterns = detectPatterns(text, BASE_CONFIG,);
    expect(patterns.length,).toBeGreaterThanOrEqual(1,);
    const top = patterns[0]!;
    expect(top.text,).toBe("abcdefghij",);
    expect(top.count,).toBe(2,);
    expect(top.positions,).toEqual([0, 15,],);
    expect(top.similarity,).toBeCloseTo(0.5, 10,);
  });

  it("tighter spacing scores higher similarity", () => {
    // Gap 1 (11 a's: gram at positions 0 and 1) vs gap 15 under windowSize 30.
    const cfg = { ...BASE_CONFIG, windowSize: 30, };
    const tight = detectPatterns("aaaaaaaaaaa", cfg,); // 11 a's: gram at positions 0 and 1
    const loose = detectPatterns("abcdefghijzzzzzabcdefghij", cfg,);
    expect(tight[0]!.similarity,).toBeCloseTo(1 - 1 / 30, 10,);
    expect(loose[0]!.similarity,).toBeCloseTo(1 - 15 / 30, 10,);
  });

  it("drops n-grams below minRepetitions occurrences", () => {
    const text = "abcdefghij.....abcdefghij";
    expect(detectPatterns(text, { ...BASE_CONFIG, minRepetitions: 3, },),).toEqual([],);
  });

  it("applies the maxSimilarity gate (threshold = maxSimilarity * 0.5)", () => {
    // Gap 15 / windowSize 30 → similarity 0.5; a maxSimilarity of 1.2
    // raises the threshold to 0.6 and must exclude the pattern.
    const text = "abcdefghijzzzzzabcdefghij";
    expect(detectPatterns(text, { ...BASE_CONFIG, maxSimilarity: 1.2, },),).toEqual([],);
  });
});

// ── computeRepetitionScore ───────────────────────────────────

describe("computeRepetitionScore", () => {
  it("scores an empty pattern list as 0", () => {
    expect(computeRepetitionScore([],),).toBe(0,);
  });

  it("scores count-1 patterns as 0 (zero log-weight)", () => {
    expect(computeRepetitionScore([{ text: "x", count: 1, positions: [0,], similarity: 0.9, },],),).toBe(0,);
  });

  it("returns the similarity itself when all patterns share the same count", () => {
    const patterns = [
      { text: "a", count: 2, positions: [0, 1,], similarity: 0.5, },
      { text: "b", count: 8, positions: [5, 9,], similarity: 0.75, },
    ];

    // Equal counts:
    const same = [
      { text: "a", count: 4, positions: [0, 1,], similarity: 0.25, },
      { text: "b", count: 4, positions: [5, 9,], similarity: 0.75, },
    ];

    expect(computeRepetitionScore(same,),).toBe(0.5,);
    // The weighted case: weights log2(2)=1 and log2(8)=3.
    expect(computeRepetitionScore(patterns,),).toBeCloseTo((0.5 * 1 + 0.75 * 3) / 4, 10,);
  });

  it("weights high-repetition patterns more heavily", () => {
    // Pattern with count 8 (weight 3, similarity 0) vs count 2 (weight 1, similarity 1).
    const patterns = [
      { text: "often", count: 8, positions: [0, 1,], similarity: 0, },
      { text: "rare", count: 2, positions: [5, 9,], similarity: 1, },
    ];

    // Weighted average = (0*3 + 1*1) / 4 = 0.25 — the noisy high-count
    // pattern drags the score below the plain mean of 0.5.
    expect(computeRepetitionScore(patterns,),).toBeCloseTo(0.25, 10,);
  });
});
