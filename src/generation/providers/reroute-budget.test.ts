// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  REROUTE_BUDGET_EXHAUSTED_CODE,
  RerouteBudget,
  RerouteBudgetExhaustedError,
} from "./reroute-budget";

describe("RerouteBudget", () => {
  test("admits exactly maxAttempts attempts then reports exhaustion", () => {
    const budget = new RerouteBudget({ maxAttempts: 2, },);

    expect(budget.tryAttempt(),).toEqual({ admitted: true, attemptsUsed: 1, remaining: 1, },);
    expect(budget.tryAttempt(),).toEqual({ admitted: true, attemptsUsed: 2, remaining: 0, },);
    expect(budget.exhausted,).toBe(true,);
    expect(budget.tryAttempt(),).toEqual({ admitted: false, reason: "exhausted", attemptsUsed: 2, },);
  });

  test("exhaustion error is named, coded and carries no prompt or credential", () => {
    const error = new RerouteBudgetExhaustedError({ reason: "exhausted", maxAttempts: 3, },);

    expect(error,).toBeInstanceOf(RerouteBudgetExhaustedError,);
    expect(error.code,).toBe(REROUTE_BUDGET_EXHAUSTED_CODE,);
    expect(error.message,).toBe("Reroute attempt budget exhausted after 3 attempts",);
    expect(error.message,).not.toContain("Bearer",);
    expect(error.message,).not.toContain("secret",);
  });

  test("a fresh quota report after admission blocks the next attempt", () => {
    let quotaReportArrived = false;
    const budget = new RerouteBudget({
      maxAttempts: 5,
      quotaBlocked: () => quotaReportArrived,
    },);

    expect(budget.tryAttempt().admitted,).toBe(true,);
    quotaReportArrived = true;
    expect(budget.tryAttempt(),).toEqual({
      admitted: false,
      reason: "quota-blocked",
      attemptsUsed: 1,
      quotaOutcome: "disable-subagents",
    },);

    expect(budget.attemptsUsed,).toBe(1,);
    expect(budget.exhausted,).toBe(false,);
  });

  test("the quota predicate is never consulted before the first attempt", () => {
    let calls = 0;
    const budget = new RerouteBudget({
      maxAttempts: 1,
      quotaBlocked: () => {
        calls++;
        return true;
      },
    },);

    expect(budget.tryAttempt().admitted,).toBe(true,);
    expect(calls,).toBe(0,);
  });

  test("a 429 that disables subagents stops with an explicit outcome", () => {
    const budget = new RerouteBudget({
      maxAttempts: 4,
      quotaBlocked: () => "disable-subagents",
    },);

    expect(budget.tryAttempt().admitted,).toBe(true,);
    expect(budget.tryAttempt(),).toEqual({
      admitted: false,
      reason: "quota-blocked",
      attemptsUsed: 1,
      quotaOutcome: "disable-subagents",
    },);

    expect(budget.attemptsUsed,).toBe(1,);
  });

  test("a 429 that waits until available reports the injected reset instant", () => {
    const budget = new RerouteBudget({
      maxAttempts: 4,
      quotaBlocked: () => "wait-until-available",
      quotaAvailableAt: () => 1_800_000,
    },);

    expect(budget.tryAttempt().admitted,).toBe(true,);
    expect(budget.tryAttempt(),).toEqual({
      admitted: false,
      reason: "quota-blocked",
      attemptsUsed: 1,
      quotaOutcome: "wait-until-available",
      availableAtMs: 1_800_000,
    },);

    expect(budget.attemptsUsed,).toBe(1,);
  });

  test("zero cap is exhausted from the start", () => {
    const budget = new RerouteBudget({ maxAttempts: 0, },);

    expect(budget.exhausted,).toBe(true,);
    expect(budget.tryAttempt(),).toEqual({ admitted: false, reason: "exhausted", attemptsUsed: 0, },);
  });
});
