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

/** Operator-approved 429 outcomes: stop subagents, or wait for availability. */
export type RerouteQuotaOutcome = "disable-subagents" | "wait-until-available";

/** Explicit admission result from {@link RerouteBudget.tryAttempt}. */
export type RerouteAttemptResult =
  | { admitted: true; attemptsUsed: number; remaining: number }
  | {
    admitted: false;
    reason: RerouteStopReason;
    attemptsUsed: number;
    /** Set when a quota report caused the stop. */
    quotaOutcome?: RerouteQuotaOutcome;
    /** Injected availability instant for `wait-until-available`. */
    availableAtMs?: number;
  };

/**
 * Named failure when the per-turn cap (or a fresh quota denial) stops the
 * turn. Messages carry metadata only — never a prompt or a credential.
 */
export class RerouteBudgetExhaustedError extends Error {
  /** Stable machine-readable code. */
  readonly code: typeof REROUTE_BUDGET_EXHAUSTED_CODE = REROUTE_BUDGET_EXHAUSTED_CODE;
  /** Which stop condition fired. */
  readonly reason: RerouteStopReason;
  /** Which 429 outcome stopped the turn, when a quota report fired. */
  readonly quotaOutcome?: RerouteQuotaOutcome;
  /** Injected availability instant for `wait-until-available`. */
  readonly availableAtMs?: number;

  constructor(options: {
    reason: RerouteStopReason;
    maxAttempts: number;
    quotaOutcome?: RerouteQuotaOutcome;
    availableAtMs?: number;
  },) {
    const { reason, maxAttempts, quotaOutcome, availableAtMs, } = options;
    super(
      reason === "exhausted"
        ? `Reroute attempt budget exhausted after ${maxAttempts} attempts`
        : "Reroute blocked by a post-admission quota report",
    );

    this.name = "RerouteBudgetExhaustedError";
    this.reason = reason;
    this.quotaOutcome = quotaOutcome;
    this.availableAtMs = availableAtMs;
  }
}

/** Construction options for one turn's budget. */
export interface RerouteBudgetOptions {
  // TODO(operator, 2026-12-05): set the manual spend-cap amount/window once
  // chosen; this budget counts attempts and never reads or spends money.
  /** Total admitted attempts across every retry and failover layer. */
  maxAttempts: number;
  /**
   * Optional post-admission quota-freshness check. Returning true means a
   * quota/rpm/token report arrived after the first admission and denies the
   * next attempt. Never called before the first attempt.
   */
  quotaBlocked?: () => boolean | RerouteQuotaOutcome | null;
  /**
   * Injected availability instant for the `wait-until-available` outcome;
   * the budget reads no clock and never sleeps.
   */
  quotaAvailableAt?: () => number | undefined;
}

/**
 * Counter for one turn. Callers pass the same instance to every layer so an
 * HTTP retry and a failover candidate cannot each spend a fresh allowance.
 */
export class RerouteBudget {
  /** Configured cap, normalized to a non-negative integer. */
  readonly maxAttempts: number;
  private attempts = 0;
  private readonly quotaBlocked?: () => boolean | RerouteQuotaOutcome | null;
  private readonly quotaAvailableAt?: () => number | undefined;

  constructor(opts: RerouteBudgetOptions,) {
    this.maxAttempts = Math.max(0, Math.trunc(opts.maxAttempts,),);
    this.quotaBlocked = opts.quotaBlocked;
    this.quotaAvailableAt = opts.quotaAvailableAt;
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

    const quotaState = this.attempts > 0 ? this.quotaBlocked?.() : undefined;
    if (
      quotaState === true || quotaState === "disable-subagents" ||
      quotaState === "wait-until-available"
    ) {
      const quotaOutcome: RerouteQuotaOutcome = quotaState === true ? "disable-subagents" : quotaState;
      return {
        admitted: false,
        reason: "quota-blocked",
        attemptsUsed: this.attempts,
        quotaOutcome,
        ...(quotaOutcome === "wait-until-available" && this.quotaAvailableAt !== undefined
          ? { availableAtMs: this.quotaAvailableAt(), }
          : {}),
      };
    }

    this.attempts++;
    return {
      admitted: true,
      attemptsUsed: this.attempts,
      remaining: this.maxAttempts - this.attempts,
    };
  }
}
