// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Pure comparator contract: no DB, network, subprocess, clock or shared state. */
import { describe, expect, it, } from "bun:test";
import type { HarnessTierId, } from "../../config/schema/harness";
import {
  balanceCandidates,
  type LoadBalanceCandidate,
  type LoadBalanceContext,
  type LoadBalanceUrgency,
} from "./load-balance";

const TIER_ORDER: readonly HarnessTierId[] = ["good", "fast",];

function context(urgency: LoadBalanceUrgency = "normal",): LoadBalanceContext {
  return { urgency, tierOrder: TIER_ORDER, };
}

function at(
  model: string,
  tier: HarnessTierId,
  facts: Partial<Pick<LoadBalanceCandidate, "cost" | "quality" | "headroom">> = {},
): LoadBalanceCandidate {
  return { profile: "profile", tier, model, ...facts, };
}

function order(
  candidates: readonly LoadBalanceCandidate[],
  urgency: LoadBalanceUrgency = "normal",
): string[] {
  return balanceCandidates(candidates, context(urgency,),).map((candidate,) => candidate.model);
}

describe("balanceCandidates", () => {
  it("weights quality high and headroom low by urgency", () => {
    const quality = at("quality", "good", { quality: 0.9, headroom: 0.1, },);
    const headroom = at("headroom", "good", { quality: 0.1, headroom: 0.9, },);

    expect(order([headroom, quality,], "high",),).toEqual(["quality", "headroom",],);
    expect(order([quality, headroom,], "low",),).toEqual(["headroom", "quality",],);
    // Normal gives both a 0.5 score, so input order survives the tie.
    expect(order([headroom, quality,], "normal",),).toEqual(["headroom", "quality",],);
  });

  it("returns a copy in input order when a model is explicit", () => {
    const candidates = [
      at("pinned", "fast", { quality: 0.1, headroom: 0.1, cost: 99, },),
      at("other", "good", { quality: 0.9, headroom: 0.9, cost: 0.1, },),
    ];

    const output = balanceCandidates(candidates, { ...context("high",), explicitModel: "pinned", },);

    expect(output.map((candidate,) => candidate.model),).toEqual(["pinned", "other",],);
    expect(output,).not.toBe(candidates,);
    expect(output[0],).toBe(candidates[0],);
  });

  it("never reorders across tiers", () => {
    const fast = at("fast", "fast", { quality: 1, headroom: 1, cost: 0.01, },);
    const good = at("good", "good", { quality: 0, headroom: 0, cost: 99, },);

    expect(order([fast, good,], "low",),).toEqual(["good", "fast",],);
    expect(order([good, fast,], "high",),).toEqual(["good", "fast",],);
  });

  it("treats unknown soft facts as the neutral prior and keeps ties stable", () => {
    const unknownFirst = at("unknown-first", "good",);
    const unknownSecond = at("unknown-second", "good",);
    const half = at("half", "good", { quality: 0.5, headroom: 0.5, },);
    const weak = at("weak", "good", { quality: 0.2, headroom: 0.2, },);

    expect(order([unknownFirst, unknownSecond,],),).toEqual(["unknown-first", "unknown-second",],);
    expect(order([unknownFirst, half,],),).toEqual(["unknown-first", "half",],);
    expect(order([weak, unknownFirst,],),).toEqual(["unknown-first", "weak",],);
  });

  it("uses cost only as the last tie-break", () => {
    const unknownCost = at("unknown-cost", "good", { quality: 0.5, headroom: 0.5, },);
    const pricey = at("pricey", "good", { quality: 0.5, headroom: 0.5, cost: 2, },);
    const cheap = at("cheap", "good", { quality: 0.5, headroom: 0.5, cost: 0.2, },);
    const lowScoreCheap = at("low-score-cheap", "good", { quality: 0.2, headroom: 0.2, cost: 0, },);
    const highScoreDear = at("high-score-dear", "good", { quality: 1, headroom: 1, cost: 99, },);

    expect(order([unknownCost, pricey, cheap,],),).toEqual(["cheap", "pricey", "unknown-cost",],);
    expect(order([lowScoreCheap, highScoreDear,],),).toEqual(["high-score-dear", "low-score-cheap",],);
  });

  it("does not mutate the input or its candidates", () => {
    const candidates = [
      at("a", "fast", { quality: 0.3, headroom: 0.8, },),
      at("b", "good", { quality: 0.9, headroom: 0.1, },),
      at("c", "fast", { quality: 0.7, headroom: 0.2, },),
    ];

    const snapshot = candidates.map((candidate,) => ({ ...candidate, }));
    const output = balanceCandidates(candidates, context("low",),);

    expect(candidates,).toEqual(snapshot,);
    expect(output,).not.toBe(candidates,);
    expect(output,).toHaveLength(candidates.length,);
    for (const candidate of candidates) { expect(output,).toContain(candidate,); }
  });

  it("ignores non-finite facts instead of turning them into zero or infinity", () => {
    const nan = at("nan", "good", { quality: Number.NaN, headroom: Number.NaN, cost: Number.NaN, },);
    const infinite = at("infinite", "good", {
      quality: Number.POSITIVE_INFINITY,
      headroom: Number.POSITIVE_INFINITY,
      cost: Number.POSITIVE_INFINITY,
    },);

    const prior = at("prior", "good",);
    const weak = at("weak", "good", { quality: 0.4, headroom: 0.4, },);
    const strong = at("strong", "good", { quality: 0.9, headroom: 0.9, },);

    expect(order([nan, infinite, prior,], "high",),).toEqual(["nan", "infinite", "prior",],);
    expect(order([weak, nan,], "high",),).toEqual(["nan", "weak",],);
    expect(order([nan, strong,], "high",),).toEqual(["strong", "nan",],);
  });
});
