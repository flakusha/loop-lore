// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * One bounded attempt budget per turn, shared by HTTP retry, provider failover
 * and candidate rotation. Pure state: no clock, no globals, no I/O, and no
 * prompt text or credentials in anything it returns or throws.
 */

/** Stable code carried by the named stop error. */
export const REROUTE_BUDGET_EXHAUSTED_CODE = "reroute_budget_exhausted";

/** Why a budget stopped admitting attempts. */
export type RerouteStopReason = "exhausted" | "quota-blocked";

/** Explicit admission result from {@link RerouteBudget.tryAttempt}. */
export type RerouteAttemptResult =
  | { admitted: true; attemptsUsed: number; remaining: number }
  | { admitted: false; reason: RerouteStopReason; attemptsUsed: number };

/**
 * Named failure when the per-turn cap (or a fresh quota denial) stops the
 * turn. Messages carry metadata only — never a prompt or a credential.
 */
export class RerouteBudgetExhaustedError extends Error {
  /** Stable machine-readable code. */
  readonly code: typeof REROUTE_BUDGET_EXHAUSTED_CODE = REROUTE_BUDGET_EXHAUSTED_CODE;
  /** Which stop condition fired. */
  readonly reason: RerouteStopReason;

  constructor(reason: RerouteStopReason, maxAttempts: number,) {
    super(
      reason === "exhausted"
        ? `Reroute attempt budget exhausted after ${maxAttempts} attempts`
        : "Reroute blocked by a post-admission quota report",
    );

    this.name = "RerouteBudgetExhaustedError";
    this.reason = reason;
  }
}

/** Construction options for one turn's budget. */
export interface RerouteBudgetOptions {
  /** Total admitted attempts across every retry and failover layer. */
  maxAttempts: number;
  /**
   * Optional post-admission quota-freshness check. Returning true means a
   * quota/rpm/token report arrived after the first admission and denies the
   * next attempt. Never called before the first attempt.
   */
  quotaBlocked?: () => boolean;
}

/**
 * Counter for one turn. Callers pass the same instance to every layer so an
 * HTTP retry and a failover candidate cannot each spend a fresh allowance.
 */
export class RerouteBudget {
  /** Configured cap, normalized to a non-negative integer. */
  readonly maxAttempts: number;
  private attempts = 0;
  private readonly quotaBlocked?: () => boolean;

  constructor(opts: RerouteBudgetOptions,) {
    this.maxAttempts = Math.max(0, Math.trunc(opts.maxAttempts,),);
    this.quotaBlocked = opts.quotaBlocked;
  }

  /** True once no further attempt can be admitted. */
  get exhausted(): boolean {
    return this.attempts >= this.maxAttempts;
  }

  /** Number of attempts admitted so far. */
  get attemptsUsed(): number {
    return this.attempts;
  }

  /**
   * Admit one attempt, incrementing the counter only when it is allowed.
   * @returns explicit admission result; a stopped turn always reports its reason
   */
  tryAttempt(): RerouteAttemptResult {
    if (this.exhausted) {
      return { admitted: false, reason: "exhausted", attemptsUsed: this.attempts, };
    }

    if (this.attempts > 0 && this.quotaBlocked?.() === true) {
      return { admitted: false, reason: "quota-blocked", attemptsUsed: this.attempts, };
    }

    this.attempts++;
    return {
      admitted: true,
      attemptsUsed: this.attempts,
      remaining: this.maxAttempts - this.attempts,
    };
  }
}
