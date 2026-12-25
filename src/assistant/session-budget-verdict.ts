// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/session-budget-verdict.ts
//
// Verdict shapes of the session budget: which limit was hit, and the
// structured `budget_exceeded` result callers render. Split out of
// session-budget.ts to keep that module within the size gate; re-exported
// there so callers keep importing from one place.

/** Which budget was hit. */
export type SessionBudgetLimit = "toolCalls" | "outputBytes" | "repeat" | "provider";

/** Successful pre-flight: the call may proceed (and is counted). */
export interface BudgetOk {
  status: "ok";
  /** Session tool-call count including this call. */
  toolCalls: number;
}

/** Advisory confirm (hard: false, call already counted) or hard stop (hard: true). */
export interface BudgetExceeded {
  status: "budget_exceeded";
  /** Which ceiling/threshold was hit. */
  limit: SessionBudgetLimit;
  /** Human-readable detail for the caller's message. */
  detail: string;
  /** Occurrences per (tool + canonical args) key — repeat verdicts only. */
  repeats?: number;
  /** Advisory confirm (`false`, call already counted) or hard stop (`true`). */
  hard: boolean;
}

/** Discriminated union the guard checks before running a tool. */
export type BudgetVerdict = BudgetOk | BudgetExceeded;

/**
 * Build the structured `budget_exceeded` verdict.
 * @param limit - Which budget was hit
 * @param hard - Whether the call is stopped (true) or advisory-flagged (false)
 * @param detail - Human-readable reason
 * @param repeats - Repeat count for repeat verdicts
 * @returns The structured verdict
 */
export function exceeded(
  limit: SessionBudgetLimit,
  hard: boolean,
  detail: string,
  repeats?: number,
): BudgetExceeded {
  return repeats === undefined
    ? { status: "budget_exceeded", limit, hard, detail, }
    : { status: "budget_exceeded", limit, hard, detail, repeats, };
}
