// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Router tests: one per strategy, capability filtering, determinism, the
 * unknown-metadata rule, and the config-rule / fallback-cap knobs.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { QUALITY_PRIOR, } from "./quality";
import {
  cachedInputTokensFor,
  clearCachedInputTokens,
  hasRoutingConstraints,
  ModelRouter,
  noteCachedInputTokens,
  type RoutableModel,
  routingReorders,
  noteCascadeAffinity,
} from "./router";
import type { GenerationRoutingConfig, } from "./routing-config";
import { AUTO_GEN, INTERACTIVE_TURN, type TaskSignal, } from "./task-signal";

import type { GradingCharacteristicRow, } from "../../models/grading-shadow";


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Router tests: one per strategy, capability filtering, determinism, the
 * unknown-metadata rule, and the config-rule / fallback-cap knobs.
 */

/** A candidate with no cost/latency annotations — the common case. */
function bare(name: string,): RoutableModel {
  return { name, model: `${name}-model`, capabilities: {}, };
}

/** Names of a route's full order, primary first. */
function order(result: { primary: RoutableModel | null; fallbacks: RoutableModel[] },): string[] {
  return [result.primary?.name ?? "", ...result.fallbacks.map((m,) => m.name),];
}

describe("ModelRouter", () => {
  describe("capability-match (default)", () => {
    it("preserves input order for unannotated candidates — the no-op property", () => {
      const router = new ModelRouter();
      const result = router.route(INTERACTIVE_TURN, [bare("a",), bare("b",), bare("c",),],);
      expect(order(result,),).toEqual(["a", "b", "c",],);
    });

    it("drops candidates that declare a missing required capability", () => {
      const router = new ModelRouter();
      const signal: TaskSignal = { ...INTERACTIVE_TURN, requiresCapabilities: ["tools",], };
      const result = router.route(signal, [
        { ...bare("no-tools",), capabilities: { tools: false, }, },
        { ...bare("yes-tools",), capabilities: { tools: true, }, },
        bare("unknown",),
      ],);

      expect(order(result,),).toEqual(["yes-tools", "unknown",],);
    });

    it("keeps every candidate when nothing declares the requirement", () => {
      const router = new ModelRouter();
      const signal: TaskSignal = { ...INTERACTIVE_TURN, requiresCapabilities: ["embeddings",], };
      const result = router.route(signal, [bare("a",), bare("b",),],);
      expect(order(result,),).toEqual(["a", "b",],);
    });
  });

  describe("cheapest", () => {
    it("sorts ascending by cost and ranks unknown cost last", () => {
      const router = new ModelRouter({ strategy: "cheapest", },);
      const result = router.route(INTERACTIVE_TURN, [
        { ...bare("pricey",), costPer1kTokens: 0.03, },
        bare("unknown",),
        { ...bare("cheap",), costPer1kTokens: 0.001, },
        { ...bare("mid",), costPer1kTokens: 0.01, },
      ],);

      expect(order(result,),).toEqual(["cheap", "mid", "pricey", "unknown",],);
    });

    it("does not throw when no candidate carries cost metadata", () => {
      const router = new ModelRouter({ strategy: "cheapest", },);
      const result = router.route(INTERACTIVE_TURN, [bare("a",), bare("b",),],);
      expect(order(result,),).toEqual(["a", "b",],);
    });
  });

  describe("fastest", () => {
    it("sorts ascending by latency and ranks unknown latency last", () => {
      const router = new ModelRouter({ strategy: "fastest", },);
      const result = router.route(INTERACTIVE_TURN, [
        { ...bare("slow",), avgLatencyMs: 900, },
        bare("unknown",),
        { ...bare("fast",), avgLatencyMs: 120, },
      ],);

      expect(order(result,),).toEqual(["fast", "slow", "unknown",],);
    });

    describe("highest-quality", () => {
      it("sorts board scores descending and treats unknown as the fallback prior", () => {
        const router = new ModelRouter({ strategy: "highest-quality", },);
        const result = router.route(INTERACTIVE_TURN, [
          bare("unknown",),
          { ...bare("high",), quality: 0.95, },
          { ...bare("low",), quality: 0.3, },
          { ...bare("prior",), quality: QUALITY_PRIOR, },
        ],);

        expect(order(result,),).toEqual(["high", "unknown", "prior", "low",],);
      });
    });
  });

  describe("round-robin", () => {
    it("rotates the primary across successive calls with the same signal", () => {
      const router = new ModelRouter({ strategy: "round-robin", },);
      const candidates = [bare("a",), bare("b",), bare("c",),];
      const primaries = [0, 1, 2, 0,].map(() => router.route(INTERACTIVE_TURN, candidates,).primary?.name);
      expect(primaries,).toEqual(["a", "b", "c", "a",],);
    });

    it("keeps the rotated order internally consistent within one call", () => {
      const router = new ModelRouter({ strategy: "round-robin", },);
      router.route(INTERACTIVE_TURN, [bare("x",),],);
      const result = router.route(INTERACTIVE_TURN, [bare("x",), bare("y",),],);
      expect(order(result,),).toEqual(["y", "x",],);
    });

    // The cursor used to advance on every call, so one rule-overridden route
    // silently consumed a round-robin slot and rotated the next one early.
    it("does not spend a slot on a call routed by a rule override", () => {
      const router = new ModelRouter({
        strategy: "round-robin",
        rules: [{ taskType: "interactive-turn", strategy: "cheapest", },],
      },);

      router.route(INTERACTIVE_TURN, [bare("a",), bare("b",),],);
      expect(order(router.route(AUTO_GEN, [bare("a",), bare("b",),],),),).toEqual(["a", "b",],);
    });
  });

  describe("config rules", () => {
    it("applies a per-taskType strategy override over the default strategy", () => {
      const config: GenerationRoutingConfig = {
        strategy: "cheapest",
        rules: [{ taskType: "interactive-turn", strategy: "fastest", },],
      };

      const router = new ModelRouter(config,);
      const result = router.route(INTERACTIVE_TURN, [
        { ...bare("slow",), avgLatencyMs: 900, costPer1kTokens: 0.0001, },
        { ...bare("fast",), avgLatencyMs: 100, costPer1kTokens: 0.05, },
      ],);

      expect(order(result,),).toEqual(["fast", "slow",],);
    });

    it("caps the fallback chain at config.fallbacks", () => {
      const router = new ModelRouter({ strategy: "cheapest", fallbacks: 1, },);
      const result = router.route(INTERACTIVE_TURN, [
        { ...bare("a",), costPer1kTokens: 3, },
        { ...bare("b",), costPer1kTokens: 2, },
        { ...bare("c",), costPer1kTokens: 1, },
      ],);

      expect(order(result,),).toEqual(["c", "b",],);
    });
  });

  describe("unknown strategy", () => {
    it("fails closed to capability-match order instead of throwing", () => {
      const router = new ModelRouter({
        strategy: "bogus" as unknown as GenerationRoutingConfig["strategy"],
      },);

      const result = router.route(INTERACTIVE_TURN, [
        { ...bare("b",), costPer1kTokens: 2, },
        { ...bare("a",), costPer1kTokens: 1, },
      ],);

      expect(order(result,),).toEqual(["b", "a",],);
    });

    it("fails closed on an unknown per-rule strategy", () => {
      const router = new ModelRouter({
        strategy: "cheapest",
        rules: [{
          taskType: "interactive-turn",
          strategy: "bogus" as unknown as GenerationRoutingConfig["strategy"],
        },],
      },);

      const result = router.route(INTERACTIVE_TURN, [
        { ...bare("b",), costPer1kTokens: 2, },
        { ...bare("a",), costPer1kTokens: 1, },
      ],);

      expect(order(result,),).toEqual(["b", "a",],);
    });
  });

  describe("cache residency tie-break", () => {
    beforeEach(() => {
      clearCachedInputTokens();
    },);

    afterEach(() => {
      clearCachedInputTokens();
    },);

    it("prefers the candidate with higher cachedInputTokens on an equal score", () => {
      const router = new ModelRouter({ strategy: "capability-match", },);
      const result = router.route(INTERACTIVE_TURN, [
        { ...bare("cold",), cachedInputTokens: 0, },
        { ...bare("warm",), cachedInputTokens: 4096, },
      ],);

      expect(order(result,),).toEqual(["warm", "cold",],);
    });

    it("treats missing cachedInputTokens as 0 (no demotion, no promotion)", () => {
      const router = new ModelRouter({ strategy: "capability-match", },);
      const result = router.route(INTERACTIVE_TURN, [
        { ...bare("no-hint",), },
        { ...bare("warm",), cachedInputTokens: 128, },
        { ...bare("also-no-hint",), },
      ],);

      expect(order(result,),).toEqual(["warm", "no-hint", "also-no-hint",],);
    });

    it("keeps original order when cache hints are tied (stable index tie-break)", () => {
      const router = new ModelRouter({ strategy: "capability-match", },);
      const result = router.route(INTERACTIVE_TURN, [
        { ...bare("a",), cachedInputTokens: 500, },
        { ...bare("b",), cachedInputTokens: 500, },
        { ...bare("c",), cachedInputTokens: 500, },
      ],);

      expect(order(result,),).toEqual(["a", "b", "c",],);
    });

    it("ignores malformed hints in noteCachedInputTokens and does not crash on missing/NaN", () => {
      noteCachedInputTokens("p", "m", undefined,);
      noteCachedInputTokens("p", "m", Number.NaN,);
      noteCachedInputTokens("p", "m", Number.POSITIVE_INFINITY,);
      noteCachedInputTokens("p", "m", -1,);
      noteCachedInputTokens("p", "m", 0,);

      const router = new ModelRouter({ strategy: "capability-match", },);
      const result = router.route(INTERACTIVE_TURN, [
        { ...bare("a",), cachedInputTokens: undefined, },
        { ...bare("b",), cachedInputTokens: Number.NaN, },
      ],);

      expect(order(result,),).toEqual(["a", "b",],);
    });

    it("noteCascadeAffinity floors at 1 without overwriting a measured hint", () => {
      noteCascadeAffinity("p", "m",);
      expect(cachedInputTokensFor("p", "m",),).toBe(1,);

      noteCachedInputTokens("p", "m", 2048,);
      noteCascadeAffinity("p", "m",);
      expect(cachedInputTokensFor("p", "m",),).toBe(2048,);
    });

    it("clearCachedInputTokens() drops stored hints", () => {
      noteCachedInputTokens("p", "m", 2048,);
      clearCachedInputTokens();
      noteCachedInputTokens("p2", "m2", 10,);
      clearCachedInputTokens();

      const router = new ModelRouter({ strategy: "capability-match", },);
      // No cachedInputTokens on candidates; nothing stored after clear.
      const result = router.route(INTERACTIVE_TURN, [bare("a",), bare("b",),],);
      expect(order(result,),).toEqual(["a", "b",],);
    });
  });

  describe("request constraints", () => {
    it("leaves the pick unchanged when no constraints are configured or requested", () => {
      const router = new ModelRouter({ strategy: "cheapest", },);
      const candidates = [
        { ...bare("pricey",), costPer1kTokens: 0.03, },
        { ...bare("cheap",), costPer1kTokens: 0.001, },
      ];

      expect(order(router.route(INTERACTIVE_TURN, candidates,),),).toEqual(["cheap", "pricey",],);
    });

    it("deny-list excludes a provider from every position in the order", () => {
      const router = new ModelRouter({ strategy: "cheapest", },);
      const signal: TaskSignal = { ...INTERACTIVE_TURN, denyProviders: ["cheap",], };
      const candidates = [
        { ...bare("cheap",), costPer1kTokens: 0.001, },
        { ...bare("pricey",), costPer1kTokens: 0.03, },
      ];

      expect(order(router.route(signal, candidates,),),).toEqual(["pricey",],);
    });

    it("allow-list keeps only named providers", () => {
      const router = new ModelRouter();
      const signal: TaskSignal = { ...INTERACTIVE_TURN, allowProviders: ["b",], };
      expect(order(router.route(signal, [bare("a",), bare("b",),],),),).toEqual(["b",],);
    });

    it("cost cap drops candidates above the ceiling and unknown-cost candidates", () => {
      const router = new ModelRouter();
      const signal: TaskSignal = { ...INTERACTIVE_TURN, maxCostPer1kTokens: 0.01, };
      const candidates = [
        { ...bare("over",), costPer1kTokens: 0.03, },
        bare("unknown",),
        { ...bare("under",), costPer1kTokens: 0.005, },
      ];

      expect(order(router.route(signal, candidates,),),).toEqual(["under",],);
    });

    it("fails closed with an explicit reason when every candidate is excluded", () => {
      const router = new ModelRouter();
      const signal: TaskSignal = { ...INTERACTIVE_TURN, allowProviders: ["missing",], };
      const result = router.route(signal, [bare("a",), bare("b",),],);
      expect(result.primary,).toBeNull();
      expect(result.fallbacks,).toEqual([],);
      expect(result.reason,).toBe("routing_constraints_excluded_all",);
      expect(result.skips,).toEqual([
        { id: "a", reason: "provider_not_allowed", },
        { id: "b", reason: "provider_not_allowed", },
      ],);
    });

    it("applies config-only constraints when no signal is present", () => {
      const router = new ModelRouter({
        strategy: "capability-match",
        denyProviders: ["a",],
      },);

      expect(order(router.route(null, [bare("a",), bare("b",),],),),).toEqual(["b",],);
    });

    it("fails closed for config-only constraints with no signal when all are excluded", () => {
      const router = new ModelRouter({
        strategy: "capability-match",
        allowProviders: ["missing",],
      },);

      const result = router.route(null, [bare("a",), bare("b",),],);

      expect(result.primary,).toBeNull();
      expect(result.fallbacks,).toEqual([],);
      expect(result.reason,).toBe("routing_constraints_excluded_all",);
      expect(result.skips,).toEqual([
        { id: "a", reason: "provider_not_allowed", },
        { id: "b", reason: "provider_not_allowed", },
      ],);
    });

    it("keeps the pre-existing empty shape when capability gates also exclude every candidate", () => {
      const router = new ModelRouter();
      const signal: TaskSignal = {
        ...INTERACTIVE_TURN,
        allowProviders: ["missing",],
        requiresCapabilities: ["tools",],
      };

      const result = router.route(signal, [
        { ...bare("a",), capabilities: { tools: false, }, },
        { ...bare("b",), capabilities: { tools: false, }, },
      ],);

      expect(result.primary,).toBeNull();
      expect(result.reason,).toBeUndefined();
      expect(result.skips,).toEqual([
        { id: "a", reason: "provider_not_allowed", },
        { id: "b", reason: "provider_not_allowed", },
      ],);
    });

    it("keeps NaN estimatedTokens dropping behavior for the context gate", () => {
      const router = new ModelRouter();
      const signal: TaskSignal = { ...INTERACTIVE_TURN, estimatedTokens: Number.NaN, };
      const result = router.route(signal, [
        { ...bare("a",), contextWindow: 100, },
        bare("b",),
      ],);

      expect(order(result,),).toEqual(["b",],);
    });
  });

  describe("edge cases", () => {
    it("returns an empty route for an empty candidate list", () => {
      const result = new ModelRouter().route(INTERACTIVE_TURN, [],);
      expect(result.primary,).toBeNull();
      expect(result.fallbacks,).toEqual([],);
    });

    it("returns the single candidate as primary with no fallbacks", () => {
      const result = new ModelRouter().route(INTERACTIVE_TURN, [bare("solo",),],);
      expect(order(result,),).toEqual(["solo",],);
    });

    it("is deterministic: the same input yields the same order", () => {
      const candidates = [
        { ...bare("a",), costPer1kTokens: 2, avgLatencyMs: 50, },
        { ...bare("b",), costPer1kTokens: 1, avgLatencyMs: 90, },
        bare("c",),
      ];

      for (const strategy of ["capability-match", "cheapest", "fastest",] as const) {
        const router = new ModelRouter({ strategy, },);
        const first = order(router.route(INTERACTIVE_TURN, candidates,),);
        const second = order(router.route(INTERACTIVE_TURN, candidates,),);
        expect(first,).toEqual(second,);
      }
    });
  });

  describe("advisory characteristic tie-break", () => {
    const NOW = Date.parse("2026-12-05T12:05:00.000Z",);

    function graded(
      name: string,
      verdict = "good",
      extra: Partial<GradingCharacteristicRow> = {},
    ): GradingCharacteristicRow {
      return {
        provider: name,
        model: `${name}-model`,
        profile: "",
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
        ...extra,
      };
    }

    const pair = (): RoutableModel[] => [bare("a",), bare("b",),];

    it("leaves the input order untouched when the flag is off", () => {
      const router = new ModelRouter();
      const catalog = [graded("b",),];
      expect(order(router.route(INTERACTIVE_TURN, pair(), { catalog, now: NOW, },),),).toEqual(["a", "b",],);
      expect(routingReorders(),).toBe(false,);
      expect(routingReorders({ strategy: "capability-match", },),).toBe(false,);
    });

    it("leaves the input order untouched for unknown, low-confidence and stale rows", () => {
      const router = new ModelRouter({ strategy: "capability-match", characteristicTieBreak: true, },);
      const neutral = [
        graded("b", "insufficient",),
        graded("b", "good", { confidence: 0.1, },),
        graded("b", "good", { window_end: "2026-12-01T12:00:00.000Z", },),
      ];

      for (const catalog of neutral.map((row,) => [row,])) {
        expect(order(router.route(INTERACTIVE_TURN, pair(), { catalog, now: NOW, },),),).toEqual(["a", "b",],);
      }
    });

    it("applies a deterministic advisory order without dropping candidates", () => {
      const router = new ModelRouter({ strategy: "capability-match", characteristicTieBreak: true, },);
      const catalog = [graded("a", "poor",), graded("b", "good",),];
      const first = router.route(INTERACTIVE_TURN, pair(), { catalog, now: NOW, },);
      expect(order(first,),).toEqual(["b", "a",],);
      expect(first.fallbacks,).toHaveLength(1,);
      expect(order(router.route(INTERACTIVE_TURN, pair(), { catalog, now: NOW, },),),).toEqual(["b", "a",],);
      expect(routingReorders({ strategy: "capability-match", characteristicTieBreak: true, },),).toBe(true,);
    });

    it("keeps capability and context hard gates intact with the flag on", () => {
      const router = new ModelRouter({ strategy: "capability-match", characteristicTieBreak: true, },);
      const catalog = [graded("b",),];
      const signal: TaskSignal = { taskType: "interactive-turn", requiresCapabilities: ["tools",], };
      const candidates: RoutableModel[] = [
        bare("a",),
        { ...bare("b",), capabilities: { tools: false, }, },
      ];

      expect(order(router.route(signal, candidates, { catalog, now: NOW, },),),).toEqual(["a",],);

      const context: TaskSignal = { taskType: "interactive-turn", estimatedTokens: 1000, };
      expect(order(router.route(context, [
        bare("a",),
        { ...bare("b",), contextWindow: 100, },
      ], { catalog, now: NOW, },),),).toEqual(["a",],);
    });

    it("keeps static strategy order when the catalog is absent", () => {
      const router = new ModelRouter({ strategy: "cheapest", characteristicTieBreak: true, },);
      const candidates = [
        { ...bare("a",), costPer1kTokens: 2, },
        { ...bare("b",), costPer1kTokens: 1, },
      ];

      expect(order(router.route(INTERACTIVE_TURN, candidates, { now: NOW, },),),).toEqual(["b", "a",],);
    });
  });
});

describe("cache residency tie-break", () => {
  it("prefers the provider that served cached input tokens among equal candidates", () => {
    clearCachedInputTokens();
    noteCachedInputTokens("b", "b-model", 128,);
    const router = new ModelRouter();
    const candidates = [
      bare("a",),
      { ...bare("b",), cachedInputTokens: cachedInputTokensFor("b", "b-model",), },
    ];

    expect(order(router.route(INTERACTIVE_TURN, candidates,),),).toEqual(["b", "a",],);
  });

  it("missing and zero cache stay neutral, never a penalty", () => {
    clearCachedInputTokens();
    noteCachedInputTokens("b", "b-model", 0,);
    noteCachedInputTokens("c", "c-model", undefined,);
    const router = new ModelRouter();
    expect(order(router.route(INTERACTIVE_TURN, [bare("a",), bare("b",), bare("c",),],),),)
      .toEqual(["a", "b", "c",],);

    expect(cachedInputTokensFor("a", "a-model",),).toBeUndefined();
  });
});

describe("hasRoutingConstraints", () => {
  it("is false when neither config nor signal constrains the route", () => {
    expect(hasRoutingConstraints(undefined, INTERACTIVE_TURN,),).toBe(false,);
  });

  it("is true when the config carries a constraint", () => {
    expect(hasRoutingConstraints({ strategy: "capability-match", maxCostPer1kTokens: 1, }, undefined,),)
      .toBe(true,);
  });

  it("is true when only the signal carries a constraint", () => {
    const signal: TaskSignal = { ...INTERACTIVE_TURN, denyProviders: ["local",], };
    expect(hasRoutingConstraints(undefined, signal,),).toBe(true,);
  });
});
