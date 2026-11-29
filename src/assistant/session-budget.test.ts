// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  REPEAT_THRESHOLDS,
  repeatKey,
  SESSION_BUDGET_DEFAULTS,
  SessionBudget,
} from "./session-budget";

/** Fixed clock starting at t0; advances by a set step per call. */
function clock(start = 1_000_000, stepMs = 0,): { now: () => number; peek: () => number } {
  let t = start;
  return { now: () => (t += stepMs), peek: () => t, };
}

describe("session-budget", () => {
  test("defaults are the documented constants", () => {
    expect(SESSION_BUDGET_DEFAULTS.maxToolCalls,).toBe(200,);
    expect(SESSION_BUDGET_DEFAULTS.maxOutputBytes,).toBe(4_000_000,);
    expect(SESSION_BUDGET_DEFAULTS.wallMs,).toBe(15 * 60_000,);
    expect(REPEAT_THRESHOLDS.confirmAt,).toBe(3,);
    expect(REPEAT_THRESHOLDS.stopAt,).toBe(5,);
  });

  test("counts tool calls per session key", () => {
    const budget = new SessionBudget();
    const first = budget.check("u1:c1", "analyze", ["x",],);
    const second = budget.check("u1:c1", "analyze", ["y",],);
    expect(first,).toEqual({ status: "ok", toolCalls: 1, },);
    expect(second,).toEqual({ status: "ok", toolCalls: 2, },);
  });

  test("sessions are independent", () => {
    const budget = new SessionBudget();
    budget.check("u1:c1", "analyze", [],);
    const other = budget.check("u2:c2", "analyze", [],);
    expect(other,).toEqual({ status: "ok", toolCalls: 1, },);
  });

  test("hard-stops the call over the tool-call ceiling and does not count it", () => {
    const budget = new SessionBudget({ ceilings: { maxToolCalls: 2, }, },);
    budget.check("s", "a", [],);
    budget.check("s", "a", [],);
    const third = budget.check("s", "b", [],);
    expect(third.status,).toBe("budget_exceeded",);
    if (third.status !== "budget_exceeded") { throw new Error("unreachable",); }
    expect(third.hard,).toBe(true,);
    expect(third.limit,).toBe("toolCalls",);
    expect(third.detail,).toContain("2 tool calls",);
    // A DIFFERENT session is unaffected.
    expect(budget.check("t", "a", [],).status,).toBe("ok",);
  });

  test("over-window session hard-stops until reset (no silent renewal)", () => {
    const { now, } = clock();
    const budget = new SessionBudget({ ceilings: { wallMs: 1_000, }, now, },);
    expect(budget.check("s", "a", [],).status,).toBe("ok",);
    // Past the window: hard stop, the session is NOT silently renewed.
    const later = budget.check("s", "a", [], { now: now() + 2_000, },);
    expect(later.status,).toBe("budget_exceeded",);
    if (later.status !== "budget_exceeded") { throw new Error("unreachable",); }
    expect(later.hard,).toBe(true,);
    expect(later.limit,).toBe("wallMs",);
    // reset() starts a new window; counters start over.
    budget.reset("s",);
    expect(budget.check("s", "a", [], { now: now() + 2_001, },),).toEqual({ status: "ok", toolCalls: 1, },);
  });

  test("wall-time ceiling hard-stops an over-window session", () => {
    const { now, } = clock();
    const budget = new SessionBudget({ ceilings: { wallMs: 1_000, }, now, },);
    budget.check("s", "a", [],);
    const verdict = budget.check("s", "b", [], { now: now() + 5_000, },);
    expect(verdict.status,).toBe("budget_exceeded",);
    if (verdict.status !== "budget_exceeded") { throw new Error("unreachable",); }
    expect(verdict.limit,).toBe("wallMs",);
  });

  describe("repeat detection", () => {
    test("advisory confirm at N (hard: false, call counted)", () => {
      const budget = new SessionBudget();
      expect(budget.check("s", "roll", ["1d6",],).status,).toBe("ok",);
      expect(budget.check("s", "roll", ["1d6",],).status,).toBe("ok",);
      const confirm = budget.check("s", "roll", ["1d6",],);
      expect(confirm.status,).toBe("budget_exceeded",);
      if (confirm.status !== "budget_exceeded") { throw new Error("unreachable",); }
      expect(confirm.hard,).toBe(false,);
      expect(confirm.limit,).toBe("repeat",);
      expect(confirm.repeats,).toBe(REPEAT_THRESHOLDS.confirmAt,);
      // Differing args are NOT a repeat.
      expect(budget.check("s", "roll", ["2d6",],).status,).toBe("ok",);
    });

    test("hard stop past M (hard: true, attempt uncounted)", () => {
      const budget = new SessionBudget();
      for (let i = 0; i < REPEAT_THRESHOLDS.stopAt; i++) {
        budget.check("s", "roll", ["1d6",],);
      }

      const stopped = budget.check("s", "roll", ["1d6",],);
      expect(stopped.status,).toBe("budget_exceeded",);
      if (stopped.status !== "budget_exceeded") { throw new Error("unreachable",); }
      expect(stopped.hard,).toBe(true,);
      expect(stopped.repeats,).toBe(REPEAT_THRESHOLDS.stopAt + 1,);
    });
  });

  describe("output bytes", () => {
    test("recordOutput + probe reports the over-ceiling limit", () => {
      const budget = new SessionBudget({ ceilings: { maxOutputBytes: 100, }, },);
      budget.check("s", "caption", [],);
      budget.recordOutput("s", 60,);
      expect(budget.probe("s",),).toBeNull();
      budget.recordOutput("s", 60,);
      const over = budget.probe("s",);
      expect(over,).not.toBeNull();
      expect(over?.limit,).toBe("outputBytes",);
      expect(over?.hard,).toBe(true,);
    });

    test("unknown session probe and record are no-ops", () => {
      const budget = new SessionBudget();
      expect(budget.probe("ghost",),).toBeNull();
      budget.recordOutput("ghost", 10,);
      expect(budget.probe("ghost",),).toBeNull();
    });

    test("negative byte recordings are clamped to zero", () => {
      const budget = new SessionBudget({ ceilings: { maxOutputBytes: 1, }, },);
      budget.check("s", "a", [],);
      budget.recordOutput("s", -50,);
      expect(budget.probe("s",),).toBeNull();
    });
  });

  test("reset forgets a session; prune drops idle ones", () => {
    // Stepping clock: every now() advances 10s, so prune() (which uses the
    // instance clock) sees the idle session past the 1s window.
    const { now, } = clock(1_000_000, 10_000,);
    const budget = new SessionBudget({ ceilings: { wallMs: 1_000, }, now, },);
    budget.check("gone", "a", [],);
    budget.reset("gone",);
    expect(budget.check("gone", "a", [],),).toEqual({ status: "ok", toolCalls: 1, },);
    budget.reset("gone",);
    budget.check("idle", "a", [],);
    budget.prune();
    // Prune removes the idle session, so the next check starts a fresh window.
    expect(budget.check("idle", "a", [],),).toEqual({ status: "ok", toolCalls: 1, },);
  });

  test("repeatKey is stable per tool+args", () => {
    expect(repeatKey("roll", ["1d6",],),).toBe('roll::["1d6"]',);
    expect(repeatKey("roll", ["1d6",],),).toBe(repeatKey("roll", ["1d6",],),);
    expect(repeatKey("roll", ["2d6",],),).not.toBe(repeatKey("roll", ["1d6",],),);
  });
});
