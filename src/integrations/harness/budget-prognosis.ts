// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Budget prognosis — the routing-rule budget of
 * `TASK-harness-budget-prognosis-and-execution-order` made executable.
 *
 * The ticket states six if/then routing rules in priority order; the harness
 * applied none of them. This module is the pure decision: given what the
 * caller declares about one turn (`PrognosisTask`) and the facts already
 * available about each admitted candidate (`PrognosisCandidate`), it answers
 * whether the turn fits and in which order the candidates run.
 *
 * Pure by construction: no I/O, no clock, no persisted state, no mutation of
 * its inputs. Every fact a rule needs is injected — a fact nobody supplies
 * leaves its rule inert rather than guessing.
 *
 * Rule 1 (explicit override) bypasses every heuristic below it. Rules 2-6
 * then apply as gates in the ticket's priority order over the incoming
 * candidate order; the reported `rule` is the FIRST rule that changed the
 * outcome, so an order the rules all left alone reports `"none"`.
 */

import type { HarnessTierId, } from "../../config/schema/harness";

/** How soon the turn must finish, as the caller declares it. */
export type PrognosisUrgency = "urgent" | "normal" | "delay-tolerant";

/** Capability class of the turn — rule 3's two pools. */
export type PrognosisComplexity = "judgment" | "mechanical";

/** What the caller declares about one turn. */
export interface PrognosisTask {
  /** Backend (profile name) the user named explicitly — rule 1. */
  requestedBackend?: string;
  /** Urgency — rule 2. */
  urgency: PrognosisUrgency;
  /** Capability class — rule 3. */
  complexity: PrognosisComplexity;
  /** Rough token estimate for the whole exchange — rule 5's budget check. */
  estimatedTokens?: number;
}

/** The already-available facts about one admitted candidate. */
export interface PrognosisCandidate {
  /** Profile name — the backend rule 1 names. */
  profile: string;
  /** Tier — rule 3's good/fast pools. */
  tier: HarnessTierId;
  /** Model id. */
  model: string;
  /** USD per 1k tokens; price alone never implies free — see `free`. */
  costPer1kTokens?: number;
  /** Truth of the injected free-tier fact; `true` only from fresh harness-live evidence. */
  free?: boolean | null;
  /** Subscription-backed provider — rule 5's subscription-first. */
  subscription?: boolean;
  /** Provider holds usable cache allocation for this turn — rule 4. */
  cached?: boolean;
  /** Lower = faster; absent = unknown, so rule 2 leaves the order alone. */
  speedRank?: number;
  /**
   * Tokens left in the provider's current budget window; `null` = no cap
   * configured, absent = unknown (rule 5 refuses to spill to it).
   */
  remainingTokens?: number | null;
}

/** Which rule decided the verdict; `"none"` when the rules changed nothing. */
export type PrognosisRule = 1 | 2 | 3 | 4 | 5 | 6 | "none";

/** The verdict: does the turn fit, in which order, and which rule decided. */
export interface PrognosisDecision {
  /** True when at least one candidate survives every gate. */
  fits: boolean;
  /** The first rule that dropped or reordered a candidate. */
  rule: PrognosisRule;
  /** The surviving candidates, in execution order. */
  order: PrognosisCandidate[];
}

/**
 * Apply the ticket's routing-rule budget to one turn's admitted candidates.
 *
 * Rules, in the ticket's priority order:
 *   1. explicit override — a named backend is routed to directly when it is
 *      available, else the turn falls through to ACP candidates; bypasses
 *      every heuristic below.
 *   2. urgency — an urgent turn takes the fastest capable candidate even at
 *      higher cost; needs `speedRank` facts, inert without them.
 *   3. capabilities — a judgment turn runs on the `good` pool only; a
 *      mechanical one may use the `fast` pool. Capability fit gates price.
 *   4. cache economics — a capability-adequate provider already holding cache
 *      allocation for this turn goes first.
 *   5. budget limits — subscription-first; a paid candidate needs a KNOWN
 *      remaining budget covering the estimate before it is routed to. A
 *      cost-zero price without a verified free fact is still paid here.
 *   6. free models — a candidate with a verified free fact (`free === true`)
 *      is an option only for a turn that tolerates delay; an UNKNOWN one is
 *      never dropped as if free. Rules 2 and 3 dominate it.
 * @param task - what the caller declares about the turn
 * @param candidates - the admitted candidates, in the incoming order
 * @returns the verdict; the input array is never mutated.
 */
export function prognose(task: PrognosisTask, candidates: PrognosisCandidate[],): PrognosisDecision {
  if (task.requestedBackend !== undefined) {
    const named = candidates.filter((candidate,) => candidate.profile === task.requestedBackend);
    const order = named.length > 0 ? named : candidates;
    return { fits: order.length > 0, rule: 1, order, };
  }

  let order = candidates;
  let rule: PrognosisRule = "none";
  const apply = (id: PrognosisRule, next: PrognosisCandidate[],): void => {
    const changed = next.length !== order.length || next.some((candidate, index,) => candidate !== order[index]);
    if (changed && rule === "none") { rule = id; }
    order = next;
  };

  // Rule 2: an urgent turn orders by speed, cost ignored. A candidate whose
  // speed is unknown ranks last; the comparator never yields NaN.
  if (task.urgency === "urgent" && order.some((candidate,) => candidate.speedRank !== undefined)) {
    apply(
      2,
      [...order,].sort((a, b,) => {
        if (a.speedRank === undefined) { return b.speedRank === undefined ? 0 : 1; }
        if (b.speedRank === undefined) { return -1; }
        return a.speedRank - b.speedRank;
      },),
    );
  }

  // Rule 3: capability fit gates price — a judgment turn never runs on a
  // fast worker to save cost.
  if (task.complexity === "judgment") {
    apply(3, order.filter((candidate,) => candidate.tier === "good"),);
  }

  // Rule 4: a provider that already holds cache allocation for this turn
  // beats a cold start elsewhere. Stable: the rest keep their order.
  if (order.some((candidate,) => candidate.cached === true)) {
    apply(4, [...order,].sort((a, b,) => (a.cached === true ? 0 : 1) - (b.cached === true ? 0 : 1)),);
  }

  // Rule 5: subscription-first; before routing to a PAID provider the known
  // remaining budget must cover the estimate — an uncapped provider (`null`)
  // always does, an unknown one never does (fail closed). Bare cost-zero does
  // not make a candidate free; only the injected fact does.
  const estimatedTokens = task.estimatedTokens ?? 0;
  apply(
    5,
    [...order.filter((candidate,) => {
      if (candidate.subscription === true || candidate.free === true) { return true; }
      return candidate.remainingTokens === null ||
        (candidate.remainingTokens !== undefined && candidate.remainingTokens >= estimatedTokens);
    },),].sort((a, b,) => (a.subscription === true ? 0 : 1) - (b.subscription === true ? 0 : 1)),
  );

  // Rule 6: only a VERIFIED free candidate is dropped on a rushed turn; an
  // UNKNOWN one (including bare cost-zero) stays in the order.
  if (task.urgency !== "delay-tolerant") {
    apply(6, order.filter((candidate,) => candidate.free !== true),);
  }

  return { fits: order.length > 0, rule, order, };
}

/**
 * LOW-PRIORITY message-classification stub. It never classifies: the typed
 * `PrognosisTask` supplied by the caller is the sole authority on the hot
 * path, and no LLM call is made here.
 * @param _message - raw turn text, intentionally unused by the stub
 * @returns null - no classification, so the declared task stands unchanged
 */
// TODO(operator, 2026-12-05): design a low-priority classifier that may SUGGEST
// (never override) the typed caller-declared prognosis fields off the hot path.
export function lowPriorityPrognosisFromMessage(_message: string,): PrognosisTask | null {
  return null;
}
