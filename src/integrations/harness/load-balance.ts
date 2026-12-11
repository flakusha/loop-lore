// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure, deterministic soft ordering of already-admitted harness candidates.
 * Hard gates (ToS, capability, ledger exhaustion, breaker, honkbox) and
 * explicit model selection happen upstream in the selector: this comparator
 * never admits or excludes, it only orders the survivors. Tier order and
 * explicit intent always outrank these soft tie-breaks; cost comes last.
 *
 * Out of scope: the ongoing grading research's P1-P7 (grading runs,
 * kill-switch, reaction/completion grading, admin panels, transcript
 * analysis). No grading schema, config, cron or DB work belongs here.
 */

import type { HarnessTierId, } from "../../config/schema/harness";
import { QUALITY_PRIOR, } from "../../generation/routing/quality";

/** One already-admitted candidate with the soft facts available for ordering. */
export interface LoadBalanceCandidate {
  profile: string;
  tier: HarnessTierId;
  model: string;
  cost?: number;
  /** Normalized 0..1 board/rating score; undefined = no fact. */
  quality?: number;
  /** Remaining budget ratio 0..1; undefined = no fact. */
  headroom?: number;
}

/** Urgency of the turn; selects the quality/headroom weights. */
export type LoadBalanceUrgency = "low" | "normal" | "high";

/** Ordering inputs from the caller. */
export interface LoadBalanceContext {
  urgency: LoadBalanceUrgency;
  tierOrder: readonly HarnessTierId[];
  /** Pinned model: explicit selection outranks soft balancing. */
  explicitModel?: string;
}

/** [quality, headroom] weights; each pair sums to 1. */
const URGENCY_WEIGHTS: Record<LoadBalanceUrgency, readonly [number, number,]> = {
  high: [0.7, 0.3,],
  normal: [0.5, 0.5,],
  low: [0.3, 0.7,],
};

/**
 * Clamp a soft fact to 0..1; a missing or non-finite fact is the neutral
 * prior, never zero.
 * @param value - raw fact, possibly absent or non-finite
 * @returns the normalized fact or the neutral prior.
 */
function normalizedFact(value: number | undefined,): number {
  if (value === undefined || !Number.isFinite(value,)) { return QUALITY_PRIOR; }
  return Math.max(0, Math.min(1, value,),);
}

/**
 * Cheapest known cost first; unknown cost last; ties stay tied.
 * @param a - first cost, or undefined when unknown
 * @param b - second cost, or undefined when unknown
 * @returns negative when a is cheaper, positive when b is, 0 on a tie.
 */
function compareCost(a: number | undefined, b: number | undefined,): number {
  if (a === undefined) { return b === undefined ? 0 : 1; }
  if (b === undefined) { return -1; }
  return a - b;
}

/**
 * Order admitted candidates by tier, then urgency-weighted quality/headroom,
 * then cost. Input is never mutated; equal scores keep input order.
 * @param candidates - survivors of the selector's hard gates
 * @param context - urgency, tier precedence and optional explicit model
 * @returns a new array of the same candidate objects in balanced order.
 */
export function balanceCandidates(
  candidates: readonly LoadBalanceCandidate[],
  context: LoadBalanceContext,
): LoadBalanceCandidate[] {
  if (context.explicitModel !== undefined) { return candidates.slice(); }

  const [qualityWeight, headroomWeight,] = URGENCY_WEIGHTS[context.urgency];
  const ranked = candidates.map((candidate, index,) => ({
    candidate,
    index,
    tierRank: context.tierOrder.indexOf(candidate.tier,),
    score: qualityWeight * normalizedFact(candidate.quality,) +
      headroomWeight * normalizedFact(candidate.headroom,),
    cost: candidate.cost !== undefined && Number.isFinite(candidate.cost,)
      ? candidate.cost
      : undefined,
  }));

  ranked.sort((a, b,) =>
    (a.tierRank - b.tierRank) ||
    (b.score - a.score) ||
    compareCost(a.cost, b.cost,) ||
    (a.index - b.index)
  );

  return ranked.map((entry,) => entry.candidate);
}
