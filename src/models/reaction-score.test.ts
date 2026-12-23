// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  MAX_REACTOR_SHARE,
  MIN_DISTINCT_REACTORS,
  MIN_SAMPLE_FLOOR,
  type ReactionScore,
  reactionScore,
  separable,
} from "./reaction-score";

/** A large-sample neutral score used as a stable comparison baseline. */
const BASELINE: ReactionScore = reactionScore({ messages: 5000, reactedMessages: 600, },);

describe("anti-gaming constants", () => {
  it("MAX_REACTOR_SHARE is a strict fraction in (0, 1)", () => {
    expect(MAX_REACTOR_SHARE,).toBeGreaterThan(0,);
    expect(MAX_REACTOR_SHARE,).toBeLessThan(1,);
  });

  it("MIN_DISTINCT_REACTORS is at least 2 (one reactor can never publish)", () => {
    expect(MIN_DISTINCT_REACTORS,).toBeGreaterThanOrEqual(2,);
  });
});

describe("reactionScore boundaries", () => {
  it("published flips exactly at MIN_SAMPLE_FLOOR", () => {
    const atFloor = reactionScore({ messages: MIN_SAMPLE_FLOOR, reactedMessages: 0, },);
    const below = reactionScore({ messages: MIN_SAMPLE_FLOOR - 1, reactedMessages: 0, },);
    expect(atFloor.published,).toBe(true,);
    expect(below.published,).toBe(false,);
    expect(below.sampleSize,).toBe(MIN_SAMPLE_FLOOR - 1,);
  });

  it("a large sample with the default prior lands just above the naive rate", () => {
    // 500/5000 = 0.10 naive; prior Beta(1,9) mean 0.10 pulls the posterior to
    // 501/5010 — slightly above 0.10 but well below the sparse-sample 1.0.
    const sparse = reactionScore({ messages: 1, reactedMessages: 1, },);
    expect(sparse.score,).toBeLessThan(0.2,);
    // 600/5000 naive = 0.12; the prior nudges the posterior to 601/5010.
    expect(BASELINE.score,).toBeGreaterThan(0.119,);
    expect(BASELINE.score,).toBeLessThan(0.13,);
  });

  it("custom priors are honored: Beta(1,1) gives the Laplace mean", () => {
    const uniform = reactionScore({ messages: 4, reactedMessages: 2, priorAlpha: 1, priorBeta: 1, },);
    expect(uniform.score,).toBeCloseTo(3 / 6, 12,);
  });

  it("stdError shrinks as the sample grows", () => {
    const small = reactionScore({ messages: 50, reactedMessages: 5, },);
    const large = reactionScore({ messages: 5000, reactedMessages: 500, },);
    expect(large.stdError,).toBeLessThan(small.stdError,);
    expect(large.stdError,).toBeGreaterThan(0,);
  });
});

describe("separable", () => {
  it("is symmetric in its arguments", () => {
    const other = reactionScore({ messages: 400, reactedMessages: 300, },);
    expect(separable(BASELINE, other,),).toBe(separable(other, BASELINE,),);
  });

  it("an identical score is never separable (zero gap)", () => {
    expect(separable(BASELINE, BASELINE,),).toBe(false,);
  });
});
