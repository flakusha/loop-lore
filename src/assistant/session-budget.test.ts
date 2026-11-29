// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the per-session budget guard (src/assistant/session-budget.ts).
 *
 * All time is driven by an injectable clock, so the tests are deterministic:
 * no sleeps, no wall-clock dependence, one fresh SessionBudget per test.
 */
import { describe, expect, test, } from "bun:test";
import {
  PRUNE_INTERVAL_MS,
  REPEAT_THRESHOLDS,
  repeatKey,
  SESSION_BUDGET_DEFAULTS,
  SessionBudget,
} from "./session-budget";

/**
 * A deterministic clock: every call advances the returned timestamp by
 * `stepMs`, starting at `startMs`. The LAST returned value stays current.
 * @param startMs - First returned timestamp
 * @param stepMs - Advance per call
 * @returns The clock closure
 */
function clock(startMs = 1_000_000, stepMs = 0,): { now: () => number } {
  let t = startMs;
  return { now: () => (t += stepMs), };
}

describe("session-budget", () => {
  test("counts tool calls per session", () => {
    const budget = new SessionBudget();
    expect(budget.check("s", { tool: "a", args: [], },),).toEqual({ status: "ok", toolCalls: 1, },);
    expect(budget.check("s", { tool: "b", args: [], },),).toEqual({ status: "ok", toolCalls: 2, },);
    // Sessions are independent.
    expect(budget.check("s2", { tool: "a", args: [], },),).toEqual({ status: "ok", toolCalls: 1, },);
  });

  test("hard-stops the call over the tool-call ceiling and does not count it", () => {
    const budget = new SessionBudget({ ceilings: { maxToolCalls: 2, }, },);
    expect(budget.check("s", { tool: "a", args: [], },).status,).toBe("ok",);
    expect(budget.check("s", { tool: "a", args: [], },).status,).toBe("ok",);
    const third = budget.check("s", { tool: "b", args: [], },);
    expect(third.status,).toBe("budget_exceeded",);
    if (third.status !== "budget_exceeded") { throw new Error("unreachable",); }
    expect(third.hard,).toBe(true,);
    expect(third.limit,).toBe("toolCalls",);
    // The refused attempt is not counted; reset() rolls the window early.
    expect(budget.check("s", { tool: "b", args: [], },).status,).toBe("budget_exceeded",);
    budget.reset("s",);
    expect(budget.check("s", { tool: "b", args: [], },),).toEqual({ status: "ok", toolCalls: 1, },);
  });

  test("a session past its window rolls and the call is allowed", () => {
    const { now, } = clock();
    const budget = new SessionBudget({ ceilings: { wallMs: 1_000, }, now, },);
    budget.check("s", { tool: "a", args: [], },);
    budget.check("s", { tool: "a", args: [], },);
    // Advance past the window: counters roll, the call is allowed and counted fresh.
    expect(budget.check("s", { tool: "a", args: [], now: now() + 2_000, },),).toEqual({ status: "ok", toolCalls: 1, },);
  });

  test("a session that hit the tool-call ceiling stays refused until the window rolls", () => {
    const { now, } = clock();
    const budget = new SessionBudget({ ceilings: { maxToolCalls: 1, wallMs: 1_000, }, now, },);
    expect(budget.check("s", { tool: "a", args: [], },).status,).toBe("ok",);
    // Inside the window: still refused.
    expect(budget.check("s", { tool: "a", args: [], now: now() + 500, },).status,).toBe("budget_exceeded",);
    // After the window rolls: allowed again, counters fresh.
    expect(budget.check("s", { tool: "a", args: [], now: now() + 1_501, },),).toEqual({ status: "ok", toolCalls: 1, },);
  });

  test("idle sessions are dropped by the time-based self-prune", () => {
    const { now, } = clock(1_000_000, 10_000,);
    const budget = new SessionBudget({ ceilings: { wallMs: 1_000, }, now, },);
    // First check primes the self-prune timestamp.
    budget.check("idle", { tool: "a", args: [], },);
    budget.check("active", { tool: "a", args: [], },);
    // Advance >= PRUNE_INTERVAL_MS: the sweep inside check drops the idle
    // session (last seen far past the 1s window); the next check for it
    // starts a fresh session.
    while (budget.check("active", { tool: "a", args: [], },).status !== "ok") { /* ceiling impossible with defaults */ }
    expect(PRUNE_INTERVAL_MS,).toBe(60_000,);
    expect(budget.check("idle", { tool: "a", args: [], },),).toEqual({ status: "ok", toolCalls: 1, },);
  });

  test("reset forgets a session; explicit prune drops idle ones", () => {
    const { now, } = clock(1_000_000, 10_000,);
    const budget = new SessionBudget({ ceilings: { wallMs: 1_000, }, now, },);
    budget.check("gone", { tool: "a", args: [], },);
    budget.reset("gone",);
    expect(budget.check("gone", { tool: "a", args: [], },),).toEqual({ status: "ok", toolCalls: 1, },);
    budget.reset("gone",);
    budget.check("idle", { tool: "a", args: [], },);
    budget.prune(now() + 60_000,);
    // Prune removed the idle session, so the next check starts a fresh window.
    expect(budget.check("idle", { tool: "a", args: [], },),).toEqual({ status: "ok", toolCalls: 1, },);
  });

  describe("repeat detection (agent-origin calls)", () => {
    test("advisory confirm at N (hard: false, call counted)", () => {
      const budget = new SessionBudget();
      expect(budget.check("s", { tool: "roll", args: ["1d6",], },).status,).toBe("ok",);
      expect(budget.check("s", { tool: "roll", args: ["1d6",], },).status,).toBe("ok",);
      const confirm = budget.check("s", { tool: "roll", args: ["1d6",], },);
      expect(confirm.status,).toBe("budget_exceeded",);
      if (confirm.status !== "budget_exceeded") { throw new Error("unreachable",); }
      expect(confirm.hard,).toBe(false,);
      expect(confirm.limit,).toBe("repeat",);
      expect(confirm.repeats,).toBe(REPEAT_THRESHOLDS.confirmAt,);
      // Differing args are NOT a repeat.
      expect(budget.check("s", { tool: "roll", args: ["2d6",], },).status,).toBe("ok",);
    });

    test("hard stop past M (hard: true, attempt uncounted)", () => {
      const budget = new SessionBudget();
      for (let i = 0; i < REPEAT_THRESHOLDS.stopAt; i++) {
        budget.check("s", { tool: "roll", args: ["1d6",], },);
      }

      const stopped = budget.check("s", { tool: "roll", args: ["1d6",], },);
      expect(stopped.status,).toBe("budget_exceeded",);
      if (stopped.status !== "budget_exceeded") { throw new Error("unreachable",); }
      expect(stopped.hard,).toBe(true,);
      expect(stopped.repeats,).toBe(REPEAT_THRESHOLDS.stopAt + 1,);
    });

    test("countRepeats: false never trips the repeat thresholds", () => {
      const budget = new SessionBudget();
      for (let i = 0; i < REPEAT_THRESHOLDS.stopAt + 2; i++) {
        const verdict = budget.check("s", { tool: "roll", args: ["1d6",], countRepeats: false, },);
        expect(verdict.status,).toBe("ok",);
      }
    });
  });

  describe("output bytes", () => {
    test("records output and flags the session on the byte ceiling", () => {
      const budget = new SessionBudget({ ceilings: { maxOutputBytes: 100, }, },);
      budget.check("s", { tool: "a", args: [], },);
      budget.recordOutput("s", { bytes: 60, },);
      expect(budget.probe("s",),).toBeNull();
      budget.recordOutput("s", { bytes: 60, },);
      const over = budget.probe("s",);
      expect(over?.limit,).toBe("outputBytes",);
      expect(over?.hard,).toBe(true,);
    });

    test("ignores output for unknown sessions and negative bytes", () => {
      const budget = new SessionBudget();
      expect(budget.probe("ghost",),).toBeNull();
      budget.recordOutput("ghost", { bytes: 10_000_000, },);
      budget.check("s", { tool: "a", args: [], },);
      budget.recordOutput("s", { bytes: -5, },);
      expect(budget.probe("s",),).toBeNull();
    });
  });

  test("defaults match the documented contract", () => {
    expect(SESSION_BUDGET_DEFAULTS.maxToolCalls,).toBe(200,);
    expect(SESSION_BUDGET_DEFAULTS.maxOutputBytes,).toBe(4_000_000,);
    expect(SESSION_BUDGET_DEFAULTS.wallMs,).toBe(15 * 60_000,);
    expect(REPEAT_THRESHOLDS.confirmAt,).toBe(3,);
    expect(REPEAT_THRESHOLDS.stopAt,).toBe(5,);
  });

  test("repeatKey is stable per tool+args", () => {
    expect(repeatKey("roll", ["1d6",],),).toBe('roll::["1d6"]',);
    expect(repeatKey("roll", ["1d6",],),).toBe(repeatKey("roll", ["1d6",],),);
    expect(repeatKey("roll", ["2d6",],),).not.toBe(repeatKey("roll", ["1d6",],),);
  });
});
