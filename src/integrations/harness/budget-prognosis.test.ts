// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Budget prognosis rule tests — one case per routing rule of
 * `TASK-harness-budget-prognosis-and-execution-order`, plus the verdict
 * shape. Pure inputs only: no DB, no ports, no clock, no shared state, so
 * every case is order-independent and parallel-safe.
 */
import { describe, expect, it, } from "bun:test";
import { prognose, type PrognosisCandidate, type PrognosisTask, } from "./budget-prognosis";

/** One candidate, uncapped and unsubscribed unless a case says otherwise. */
function candidate(overrides: Partial<PrognosisCandidate> = {},): PrognosisCandidate {
  return { profile: "p", tier: "fast", model: "p/model", remainingTokens: null, ...overrides, };
}

/** A task with the neutral defaults every rule below can override. */
function task(overrides: Partial<PrognosisTask> = {},): PrognosisTask {
  return { urgency: "normal", complexity: "mechanical", estimatedTokens: 100, ...overrides, };
}

describe("prognose — rule 1 (explicit override)", () => {
  it("routes to the named backend directly, bypassing every heuristic below", () => {
    // The named backend is a fast tier on an urgent judgment turn and its
    // budget cannot cover the estimate — rules 2, 3, 5 and 6 would all drop it.
    const decision = prognose(
      task({ requestedBackend: "named", urgency: "urgent", complexity: "judgment", estimatedTokens: 1_000_000, },),
      [
        candidate({ profile: "named", tier: "fast", remainingTokens: 0, },),
        candidate({ profile: "other", tier: "good", },),
      ],
    );

    expect(decision.rule,).toBe(1,);
    expect(decision.fits,).toBe(true,);
    expect(decision.order.map((c,) => c.profile),).toEqual(["named",],);
  });

  it("falls through to the ACP candidates when the named backend is unavailable", () => {
    const decision = prognose(
      task({ requestedBackend: "absent", },),
      [candidate({ profile: "a", },), candidate({ profile: "b", },),],
    );

    expect(decision.rule,).toBe(1,);
    expect(decision.order.map((c,) => c.profile),).toEqual(["a", "b",],);
  });
});

describe("prognose — rule 2 (urgency)", () => {
  it("takes the fastest capable candidate on an urgent turn even at higher cost", () => {
    const decision = prognose(
      task({ urgency: "urgent", },),
      [
        candidate({ profile: "slow-cheap", costPer1kTokens: 0.1, speedRank: 5, },),
        candidate({ profile: "fast-pricey", costPer1kTokens: 9, speedRank: 1, },),
        candidate({ profile: "unknown-speed", },),
      ],
    );

    expect(decision.rule,).toBe(2,);
    expect(decision.order.map((c,) => c.profile),).toEqual(["fast-pricey", "slow-cheap", "unknown-speed",],);
  });

  it("leaves the order alone when no candidate reports a speed", () => {
    const decision = prognose(
      task({ urgency: "urgent", },),
      [candidate({ profile: "a", },), candidate({ profile: "b", },),],
    );

    expect(decision.rule,).toBe("none",);
    expect(decision.order.map((c,) => c.profile),).toEqual(["a", "b",],);
  });
});

describe("prognose — rule 3 (capabilities)", () => {
  it("keeps a judgment turn on the good pool only", () => {
    const decision = prognose(
      task({ complexity: "judgment", },),
      [candidate({ profile: "a", tier: "fast", },), candidate({ profile: "b", tier: "good", },),],
    );

    expect(decision.rule,).toBe(3,);
    expect(decision.order,).toEqual([candidate({ profile: "b", tier: "good", },),],);
  });

  it("leaves a mechanical turn free to use the fast pool", () => {
    const decision = prognose(
      task({ complexity: "mechanical", },),
      [candidate({ profile: "a", tier: "fast", },), candidate({ profile: "b", tier: "good", },),],
    );

    expect(decision.rule,).toBe("none",);
    expect(decision.order.map((c,) => c.tier),).toEqual(["fast", "good",],);
  });
});

describe("prognose — rule 4 (cache economics)", () => {
  it("prefers the provider that already holds cache allocation", () => {
    const decision = prognose(
      task({},),
      [
        candidate({ profile: "cold", },),
        candidate({ profile: "warm", cached: true, },),
        candidate({ profile: "colder", },),
      ],
    );

    expect(decision.rule,).toBe(4,);
    expect(decision.order.map((c,) => c.profile),).toEqual(["warm", "cold", "colder",],);
  });
});

describe("prognose — rule 5 (budget limits)", () => {
  it("puts subscription-backed candidates first", () => {
    const decision = prognose(
      task({},),
      [candidate({ profile: "paid", costPer1kTokens: 2, },), candidate({ profile: "sub", subscription: true, },),],
    );

    expect(decision.rule,).toBe(5,);
    expect(decision.order.map((c,) => c.profile),).toEqual(["sub", "paid",],);
  });

  it("refuses a paid candidate whose known remaining budget cannot cover the estimate", () => {
    const decision = prognose(
      task({ estimatedTokens: 500, },),
      [
        candidate({ profile: "broke", costPer1kTokens: 2, remainingTokens: 10, },),
        candidate({ profile: "unknown-budget", costPer1kTokens: 2, remainingTokens: undefined, },),
        candidate({ profile: "covered", costPer1kTokens: 2, remainingTokens: 500, },),
      ],
    );

    expect(decision.rule,).toBe(5,);
    expect(decision.order.map((c,) => c.profile),).toEqual(["covered",],);
  });
});

describe("prognose — rule 6 (free models)", () => {
  it("drops a free model unless the turn tolerates delay", () => {
    const candidates = [
      candidate({ profile: "free", costPer1kTokens: 0, },),
      candidate({ profile: "paid", costPer1kTokens: 2, },),
    ];

    const rushed = prognose(task({ urgency: "normal", },), candidates,);
    expect(rushed.rule,).toBe(6,);
    expect(rushed.order.map((c,) => c.profile),).toEqual(["paid",],);

    const patient = prognose(task({ urgency: "delay-tolerant", },), candidates,);
    expect(patient.rule,).toBe("none",);
    expect(patient.order.map((c,) => c.profile),).toEqual(["free", "paid",],);
  });
});

describe("prognose — verdict", () => {
  it("does not fit when no candidate survives the gates", () => {
    const decision = prognose(
      task({ urgency: "urgent", },),
      [candidate({ profile: "free", costPer1kTokens: 0, },),],
    );

    expect(decision.fits,).toBe(false,);
    expect(decision.order,).toEqual([],);
  });

  it("is deterministic and never mutates its input", () => {
    const candidates = [
      candidate({ profile: "a", costPer1kTokens: 2, speedRank: 3, },),
      candidate({ profile: "b", costPer1kTokens: 2, speedRank: 1, },),
    ];

    const snapshot = [...candidates,];
    const first = prognose(task({ urgency: "urgent", },), candidates,);
    const second = prognose(task({ urgency: "urgent", },), candidates,);

    expect(candidates,).toEqual(snapshot,);
    expect(second,).toEqual(first,);
  });
});
