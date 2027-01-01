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
  type ProviderLimits,
  PRUNE_INTERVAL_MS,
  REPEAT_THRESHOLDS,
  repeatKey,
  SESSION_BUDGET_DEFAULTS,
  SessionBudget,
  sessionBudget,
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

  test("an idle session is dropped only when a self-triggered sweep runs", () => {
    const t0 = 1_000_000;
    const budget = new SessionBudget({ ceilings: { wallMs: 1_000, }, },);
    // The first check primes the self-prune timestamp (sweep at t0).
    expect(budget.check("idle", { tool: "a", args: [], now: t0, },).status,).toBe("ok",);
    expect(budget.check("active", { tool: "a", args: [], now: t0 + 500, },).status,).toBe("ok",);
    expect(budget.sessionCount,).toBe(2,);
    // Inside the interval: "idle" is already past the 1s window, but the
    // sweep runs at most once per PRUNE_INTERVAL_MS, so it survives.
    expect(budget.check("active", { tool: "a", args: [], now: t0 + 30_000, },).status,).toBe("ok",);
    expect(budget.sessionCount,).toBe(2,);
    // At the next sweep boundary the sweep runs once and drops the idle
    // session; the active one (last seen inside the window) survives.
    expect(budget.check("active", { tool: "a", args: [], now: t0 + PRUNE_INTERVAL_MS, },).status,).toBe("ok",);
    expect(budget.sessionCount,).toBe(1,);
    expect(PRUNE_INTERVAL_MS,).toBe(60_000,);
  });

  test("reset forgets a session; explicit prune drops idle ones", () => {
    const t0 = 1_000_000;
    const budget = new SessionBudget({ ceilings: { wallMs: 1_000, }, },);
    expect(budget.check("gone", { tool: "a", args: [], now: t0, },),).toEqual({ status: "ok", toolCalls: 1, },);
    budget.reset("gone",);
    expect(budget.sessionCount,).toBe(0,);
    expect(budget.check("gone", { tool: "a", args: [], now: t0 + 1, },),).toEqual({ status: "ok", toolCalls: 1, },);
    budget.reset("gone",);
    expect(budget.check("idle", { tool: "a", args: [], now: t0 + 1, },).status,).toBe("ok",);
    // Time passes with no sweep (still inside PRUNE_INTERVAL_MS of the t0
    // sweep): the idle session survives even though it is past its window.
    expect(budget.check("watcher", { tool: "a", args: [], now: t0 + 59_999, },).status,).toBe("ok",);
    expect(budget.sessionCount,).toBe(2,);
    // The explicit sweep drops exactly the idle session.
    budget.prune(t0 + 60_000,);
    expect(budget.sessionCount,).toBe(1,);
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

    test("a session over the byte ceiling is refused until the window rolls", () => {
      const t0 = 1_000_000;
      const budget = new SessionBudget({ ceilings: { maxOutputBytes: 100, wallMs: 1_000, }, },);
      expect(budget.check("s", { tool: "a", args: [], now: t0, },).status,).toBe("ok",);
      budget.recordOutput("s", { bytes: 200, now: t0, },);
      // Inside the window: hard refusal with limit outputBytes, uncounted.
      const refused = budget.check("s", { tool: "b", args: [], now: t0 + 500, },);
      expect(refused.status,).toBe("budget_exceeded",);
      if (refused.status !== "budget_exceeded") { throw new Error("unreachable",); }
      expect(refused.limit,).toBe("outputBytes",);
      expect(refused.hard,).toBe(true,);
      // After the window rolls: allowed again, counters fresh.
      expect(budget.check("s", { tool: "b", args: [], now: t0 + 1_500, },),).toEqual({ status: "ok", toolCalls: 1, },);
      expect(budget.probe("s",),).toBeNull();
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

  describe("provider limits", () => {
    test("a ledger refusal hard-stops the call for that profile", () => {
      const seen: Array<{ profile: string; limits: ProviderLimits | undefined }> = [];
      const ledger = {
        check: (profile: string, limits: ProviderLimits | undefined,) => {
          seen.push({ profile, limits, },);
          return { allowed: false as const, reason: "rpm" as const, retryAtMs: 2_000_000, };
        },
      };

      const budget = new SessionBudget({ ledger, },);
      const verdict = budget.check("s", {
        tool: "a",
        args: [],
        provider: { profile: "acp-fast", limits: { rpm: 30, }, },
      },);

      expect(verdict.status,).toBe("budget_exceeded",);
      if (verdict.status !== "budget_exceeded") { throw new Error("unreachable",); }
      expect(verdict.limit,).toBe("provider",);
      expect(verdict.hard,).toBe(true,);
      expect(verdict.detail,).toContain("acp-fast",);
      expect(verdict.detail,).toContain("rpm",);
      expect(seen,).toEqual([{ profile: "acp-fast", limits: { rpm: 30, }, },],);
      // Refused hard and uncounted: the same session stays refused.
      expect(budget.check("s", { tool: "b", args: [], provider: { profile: "acp-fast", }, },).status,).toBe(
        "budget_exceeded",
      );
    });

    test("consults the provider only when both a ledger and a provider are present", () => {
      let consulted = 0;
      const ledger = {
        check: () => {
          consulted += 1;
          return { allowed: true as const, };
        },
      };

      // No ledger: provider limits are not enforced.
      expect(new SessionBudget().check("s", { tool: "a", args: [], provider: { profile: "p", }, },).status,).toBe(
        "ok",
      );

      // Ledger but no provider on the call: not consulted.
      expect(new SessionBudget({ ledger, },).check("s", { tool: "a", args: [], },).status,).toBe("ok",);
      expect(consulted,).toBe(0,);
      // Both: consulted, and an allowing ledger leaves the call ok.
      expect(
        new SessionBudget({ ledger, },).check("s", { tool: "a", args: [], provider: { profile: "p", }, },).status,
      ).toBe("ok",);

      expect(consulted,).toBe(1,);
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

describe("sessionBudget singleton", () => {
  test("exports a shared SessionBudget instance", () => {
    expect(sessionBudget,).toBeInstanceOf(SessionBudget,);
    expect(typeof sessionBudget.check,).toBe("function",);
    expect(typeof sessionBudget.reset,).toBe("function",);
  });
});
