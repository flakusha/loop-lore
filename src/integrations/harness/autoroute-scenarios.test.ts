// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Select-level scenario matrix for the local autorouting fanout
 * (`ProfileSelector.select`). Scenario imitation: each case builds a selector
 * over injected fakes, feeds a `TurnRequirement`, and asserts the admitted
 * candidate ordering (and, where denial applies, an empty/shorter list).
 *
 * Resource contract: in-memory fakes only — no DB, no ports, no subprocess,
 * no fixed paths. Unique provider names per file; registered in setup,
 * unregistered in teardown. Admin-settings singleton reset before/after every
 * case. Deterministic clocks via injected `clock`. Parallel-safe: no
 * `mock.module`.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { AcpProfileConfig, } from "../../config/schema/harness";
import { registerProvider, unregisterProvider, } from "../../generation/providers/registry";
import type { LLMProvider, } from "../../generation/providers/types";
import { routingReorders, } from "../../generation/routing/router";
import type { GradingCharacteristicRow, } from "../../models/grading-shadow";
import { resetHarnessAdminSettings, } from "./admin-settings";
import { type FakeAdapterSpec, fakeFactory, } from "./fakes";
import { ProfileBreaker, } from "./profile-breaker";
import { ProfileRegistry, } from "./profile-registry";
import { ProfileSelector, } from "./profile-selector";
import { UsageLedger, } from "./usage-ledger";

/** Provider names unique to this file. */
const P = (n: string,) => `scn-${n}`;

function registerPriced(name: string, cost: number,): void {
  registerProvider(name, { capabilities: { label: name, costPer1kTokens: cost, }, } as unknown as LLMProvider,);
}

function cfg(name: string, good: string, fast: string, extra: Partial<AcpProfileConfig> = {},): AcpProfileConfig {
  return {
    name,
    command: ["fake", name,],
    tiers: {
      good: { model: good, capabilities: ["tools", "thinking",], },
      fast: { model: fast, capabilities: ["tools",], },
    },
    tosGrayzoneAcknowledged: true,
    ...extra,
  };
}

function makeSelector(
  profiles: AcpProfileConfig[],
  specs: Record<string, FakeAdapterSpec>,
  opts: {
    clock?: () => number;
    costs?: Map<string, number>;
    quality?: Map<string, number>;
    characteristics?: readonly GradingCharacteristicRow[];
    characteristicTieBreak?: boolean;
    characteristicNow?: number;
    ledger?: UsageLedger;
    quotaPollTtlMs?: number;
  } = {},
): ProfileSelector {
  const { factory, } = fakeFactory(specs,);
  const registry = new ProfileRegistry({ acp: { enabled: true, profiles, }, factory, },);
  return new ProfileSelector(
    {
      registry,
      ledger: opts.ledger ?? new UsageLedger(opts.clock ?? ((): number => 1),),
      breaker: new ProfileBreaker(registry.healthThresholds.bind(registry,), opts.clock ?? ((): number => 1),),
    },
    {
      costPer1kTokens: opts.costs,
      qualityByModel: opts.quality,
      quotaPollTtlMs: opts.quotaPollTtlMs,
      clock: opts.clock,
      characteristics: opts.characteristics,
      characteristicTieBreak: opts.characteristicTieBreak,
      characteristicNow: opts.characteristicNow,
    },
  );
}

beforeEach(() => {
  resetHarnessAdminSettings();
},);

afterEach(() => {
  resetHarnessAdminSettings();
},);

// ---------------------------------------------------------------------------
// Factor 1 — direct model request pin
// ---------------------------------------------------------------------------
describe("scenario A: direct model request pin", () => {
  it("admits only the tier whose model equals the pinned model", async () => {
    const a = cfg("a", `${P("a",)}/good`, `${P("a",)}/fast`,);
    const b = cfg("b", `${P("b",)}/good`, `${P("b",)}/fast`,);
    const selector = makeSelector([a, b,], {
      a: { models: [`${P("a",)}/good`, `${P("a",)}/fast`,], },
      b: { models: [`${P("b",)}/good`, `${P("b",)}/fast`,], },
    },);

    const picks = await selector.select({
      taskType: "mechanical",
      needsCapabilities: ["tools",],
      model: `${P("a",)}/good`,
    },);

    expect(picks.map((c,) => c.profile),).toEqual(["a",],);
    expect(picks[0]?.model,).toBe(`${P("a",)}/good`,);
  });

  it("admits nothing when the pinned model is not advertised", async () => {
    const a = cfg("a", `${P("a",)}/good`, `${P("a",)}/fast`,);
    const selector = makeSelector([a,], { a: { models: [`${P("a",)}/fast`,], }, },);
    const picks = await selector.select({
      taskType: "mechanical",
      needsCapabilities: ["tools",],
      model: `${P("a",)}/good`,
    },);

    expect(picks,).toEqual([],);
  });
});

// ---------------------------------------------------------------------------
// Factor 2 — cache locality tie-break (currently dead by default)
// ---------------------------------------------------------------------------
describe("scenario B: cache locality tie-break default inert", () => {
  it("routingReorders() is false by default (cache tie-break inert)", () => {
    expect(routingReorders(),).toBe(false,);
  });
});

// ---------------------------------------------------------------------------
// Factor 3 — free/price
// ---------------------------------------------------------------------------
describe("scenario C: free/price cost ordering", () => {
  it("cheaper discovered candidate wins; unpriced ranks last", async () => {
    registerPriced(P("cheap",), 0.5,);
    registerPriced(P("pricey",), 2,);
    const cheap = cfg("cheap", `${P("cheap",)}/m`, `${P("cheap",)}/m`,);
    const pricey = cfg("pricey", `${P("pricey",)}/m`, `${P("pricey",)}/m`,);
    const unpriced = cfg("unpriced", `${P("unpriced",)}/m`, `${P("unpriced",)}/m`,);
    const selector = makeSelector([pricey, unpriced, cheap,], {
      pricey: { models: [`${P("pricey",)}/m`,], },
      unpriced: { models: [`${P("unpriced",)}/m`,], },
      cheap: { models: [`${P("cheap",)}/m`,], },
    },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks.map((c,) => c.profile),).toEqual(["cheap", "pricey", "unpriced",],);
    try {
      unregisterProvider(P("cheap",),);
      unregisterProvider(P("pricey",),);
      unregisterProvider(P("unpriced",),);
    } catch {}
  });
});

// ---------------------------------------------------------------------------
// Factor 4 — capability
// ---------------------------------------------------------------------------
describe("scenario D: capability admission", () => {
  it("admits only tiers whose capabilities cover the requirement", async () => {
    const a = cfg("a", `${P("a",)}/good`, `${P("a",)}/fast`,);
    const selector = makeSelector([a,], { a: { models: [`${P("a",)}/good`, `${P("a",)}/fast`,], }, },);
    const picks = await selector.select({ taskType: "planning", needsCapabilities: ["thinking",], },);
    expect(picks.map((c,) => c.tier),).toEqual(["good",],);
  });

  it("admits nothing when no tier covers", async () => {
    const a = cfg("a", `${P("a",)}/good`, `${P("a",)}/fast`,);
    const { fast, good, } = a.tiers;
    if (fast === undefined || good === undefined) { throw new Error("cfg() must provide both tiers",); }
    fast.capabilities = [];
    good.capabilities = [];
    const selector = makeSelector([a,], { a: { models: [`${P("a",)}/good`, `${P("a",)}/fast`,], }, },);
    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks,).toEqual([],);
  });
});

// ---------------------------------------------------------------------------
// Factor 5 — ratings (quality)
// ---------------------------------------------------------------------------
describe("scenario E: quality tie-break within equal cost", () => {
  it("higher board score wins among cost-tied candidates", async () => {
    const a = cfg("a", `${P("a",)}/modelA`, `${P("a",)}/modelA`,);
    const b = cfg("b", `${P("b",)}/modelB`, `${P("b",)}/modelB`,);
    const selector = makeSelector([a, b,], {
      a: { models: [`${P("a",)}/modelA`,], },
      b: { models: [`${P("b",)}/modelB`,], },
    }, { quality: new Map([["modela", 0.2,], ["modelb", 0.9,],],), },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks.map((c,) => c.profile),).toEqual(["b", "a",],);
  });
});

// ---------------------------------------------------------------------------
// Factor 6 — internal saved performed metrics (characteristics)
// ---------------------------------------------------------------------------
describe("scenario F: characteristics advisory tie-break", () => {
  it("characteristicTieBreak reorders only when opted in", async () => {
    const a = cfg("a", `${P("a",)}/m`, `${P("a",)}/m`,);
    const b = cfg("b", `${P("b",)}/m`, `${P("b",)}/m`,);
    const NOW = Date.parse("2026-12-05T12:05:00.000Z",);
    const mkRow = (profile: string, model: string, verdict: string,) => ({
      provider: "",
      model,
      profile,
      tier: "",
      task_type: "",
      surface: "",
      context_band: "",
      verdict,
      confidence: 1,
      sample_count: 20,
      use_scenario_tags_json: "[]",
      pitfall_tags_json: "[]",
      evidence_refs_json: "[]",
      quality_score: 1,
      error_rate: 0,
      latency_p50_ms: null,
      latency_p95_ms: null,
      cost_per_1k_observed: null,
      window_start: "2026-12-05T11:00:00.000Z",
      window_end: "2026-12-05T12:00:00.000Z",
      last_graded_at: "2026-12-05T12:00:00.000Z",
      rubric_version: "v1",
      source: "shadow",
    });

    const rows = [
      mkRow("a", `${P("a",)}/m`, "poor",),
      mkRow("b", `${P("b",)}/m`, "good",),
    ];
    // makeSelector calls below need characteristicNow

    void NOW;
    const off = makeSelector([a, b,], {
      a: { models: [`${P("a",)}/m`,], },
      b: { models: [`${P("b",)}/m`,], },
    }, { characteristics: rows, characteristicTieBreak: false, characteristicNow: NOW, },);

    const on = makeSelector([a, b,], {
      a: { models: [`${P("a",)}/m`,], },
      b: { models: [`${P("b",)}/m`,], },
    }, { characteristics: rows, characteristicTieBreak: true, characteristicNow: NOW, },);

    const offPicks = await off.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    const onPicks = await on.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(offPicks.map((c,) => c.profile),).toEqual(["a", "b",],);
    expect(onPicks.map((c,) => c.profile),).toEqual(["b", "a",],);
  });
});

// ---------------------------------------------------------------------------
// Factor 7 — available token budget (ledger)
// ---------------------------------------------------------------------------
describe("scenario G: ledger token budget", () => {
  it("skips a profile whose daily token cap is exhausted (empty candidate)", async () => {
    const a = cfg("a", `${P("a",)}/m`, `${P("a",)}/m`, { limits: { tokensPerDay: 0, }, } as Partial<AcpProfileConfig>,);
    const selector = makeSelector([a,], { a: { models: [`${P("a",)}/m`,], }, },);
    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks,).toEqual([],);
  });
});

// ---------------------------------------------------------------------------
// Factor 8 — remaining subscription budget (free-tier ToS)
// ---------------------------------------------------------------------------
describe("scenario H: free-tier ToS gate", () => {
  it("denies subscription-backed free tier when ToS unacknowledged (empty)", async () => {
    const a = cfg("a", `${P("a",)}/m`, `${P("a",)}/m`, { harness: "codex", tosGrayzoneAcknowledged: false, },);
    const selector = makeSelector([a,], { a: { models: [`${P("a",)}/m`,], }, },);
    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks,).toEqual([],);
  });
});

// ---------------------------------------------------------------------------
// Factor 9 — urgency
// ---------------------------------------------------------------------------
describe("scenario I: urgency / priority bias", () => {
  it("positive priority prefers good tier first", async () => {
    const a = cfg("a", `${P("a",)}/good`, `${P("a",)}/fast`,);
    const selector = makeSelector([a,], { a: { models: [`${P("a",)}/good`, `${P("a",)}/fast`,], }, },);
    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: [], priority: 5, },);
    expect(picks.length,).toBeGreaterThan(0,);
    expect(picks[0]?.tier,).toBe("good",);
  });

  it("prognosis admits both tiers", async () => {
    const a = cfg("a", `${P("a",)}/good`, `${P("a",)}/fast`,);
    const selector = makeSelector([a,], { a: { models: [`${P("a",)}/good`, `${P("a",)}/fast`,], }, },);
    const picks = await selector.select({
      taskType: "mechanical",
      needsCapabilities: [],
      prognosis: { estimatedTokens: 10, complexity: "mechanical", urgency: "normal", },
    },);

    expect(picks.length,).toBeGreaterThan(0,);
  });
});
