// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { createConfigSchema, envMap, jsonSchema, validate, } from "../schema-class";
import {
  clampCompactionKeepLast,
  clampCompactionThreshold,
  clampPromptBudget,
  clampPromptCount,
  clampPromptRatio,
  clampRecommendedContextTokens,
  COMPACTION_KEEP_LAST_BOUNDS,
  COMPACTION_MODEL_ROLES,
  COMPACTION_STRATEGIES,
  COMPACTION_THRESHOLD_BOUNDS,
  effectivePromptBudget,
  isCompactionModelRole,
  isCompactionStrategy,
  isLorePrefilterMode,
  PROMPT_BUDGET_BOUNDS,
  PROMPT_COUNT_MAX,
  PROMPT_DEFAULTS,
  PROMPT_RATIO_BOUNDS,
  PROMPT_RATIO_DEFAULT,
  PROMPT_TOKEN_CAP_DEFAULT,
  promptMeta,
  PromptSection,
  RECOMMENDED_CONTEXT_AUTO,
  RECOMMENDED_CONTEXT_BOUNDS,
} from "./prompt";

describe("PromptSection", () => {
  test("defaults keep the historical 1024-token caps", () => {
    const prompt = new PromptSection();
    expect(prompt.loreTokenBudget,).toBe(PROMPT_TOKEN_CAP_DEFAULT,);
    expect(prompt.memoryTokenBudget,).toBe(PROMPT_TOKEN_CAP_DEFAULT,);
    expect(prompt.itemsTokenBudget,).toBe(PROMPT_TOKEN_CAP_DEFAULT,);
    expect(PROMPT_DEFAULTS.loreTokenBudget,).toBe(1024,);
    expect(PROMPT_DEFAULTS.itemsTokenBudget,).toBe(1024,);
  });

  test("constructor clamps overrides into bounds", () => {
    expect(new PromptSection({ loreTokenBudget: 10, },).loreTokenBudget,).toBe(PROMPT_BUDGET_BOUNDS.min,);
    expect(new PromptSection({ loreTokenBudget: 1_000_000, },).loreTokenBudget,).toBe(PROMPT_BUDGET_BOUNDS.max,);
    expect(new PromptSection({ memoryTokenBudget: -5, },).memoryTokenBudget,).toBe(PROMPT_BUDGET_BOUNDS.min,);
    expect(new PromptSection({ itemsTokenBudget: 10, },).itemsTokenBudget,).toBe(PROMPT_BUDGET_BOUNDS.min,);
    expect(new PromptSection({ itemsTokenBudget: 1_000_000, },).itemsTokenBudget,).toBe(PROMPT_BUDGET_BOUNDS.max,);
  });

  test("in-bounds overrides pass through", () => {
    const prompt = new PromptSection({ loreTokenBudget: 2048, memoryTokenBudget: 256, itemsTokenBudget: 512, },);
    expect(prompt.loreTokenBudget,).toBe(2048,);
    expect(prompt.memoryTokenBudget,).toBe(256,);
    expect(prompt.itemsTokenBudget,).toBe(512,);
  });

  test("clampPromptBudget falls back to the default on non-finite values", () => {
    expect(clampPromptBudget(undefined,),).toBe(PROMPT_TOKEN_CAP_DEFAULT,);
    expect(clampPromptBudget(null,),).toBe(PROMPT_TOKEN_CAP_DEFAULT,);
    expect(clampPromptBudget(Number.NaN,),).toBe(PROMPT_TOKEN_CAP_DEFAULT,);
    expect(clampPromptBudget(256.9,),).toBe(256,);
  });

  test("clampPromptCount bounds counts and falls back on non-finite values", () => {
    expect(PROMPT_COUNT_MAX,).toBe(100_000,);
    expect(clampPromptCount(undefined, 7,),).toBe(7,);
    expect(clampPromptCount(Number.NaN, 7,),).toBe(7,);
    expect(clampPromptCount(-3, 7,),).toBe(0,);
    expect(clampPromptCount(3.9, 7,),).toBe(3,);
    expect(clampPromptCount(1_000_000, 7,),).toBe(PROMPT_COUNT_MAX,);
    expect(clampPromptCount(50, 7, 10,),).toBe(10,);
  });

  test("compaction model roles are the known aux/general pair", () => {
    expect(COMPACTION_MODEL_ROLES,).toEqual(["aux", "general",],);
    expect(isCompactionModelRole("aux",),).toBe(true,);
    expect(isCompactionModelRole("general",),).toBe(true,);
    expect(isCompactionModelRole("main",),).toBe(false,);
    expect(isCompactionModelRole(undefined,),).toBe(false,);
  });

  test("lore prefilter mode accepts auto and off only", () => {
    expect(isLorePrefilterMode("auto",),).toBe(true,);
    expect(isLorePrefilterMode("off",),).toBe(true,);
    expect(isLorePrefilterMode("on",),).toBe(false,);
    expect(isLorePrefilterMode(undefined,),).toBe(false,);
  });

  test("compaction strategy accepts sliding/summarize/truncate only", () => {
    expect(COMPACTION_STRATEGIES,).toEqual(["summarize", "sliding", "truncate",],);
    expect(isCompactionStrategy("summarize",),).toBe(true,);
    expect(isCompactionStrategy("sliding",),).toBe(true,);
    expect(isCompactionStrategy("truncate",),).toBe(true,);
    expect(isCompactionStrategy("compress",),).toBe(false,);
    expect(isCompactionStrategy(undefined,),).toBe(false,);
  });

  test("compaction knobs clamp to their bounds and default to shipped behavior", () => {
    expect(PROMPT_DEFAULTS.compactionStrategy,).toBe("summarize",);
    expect(PROMPT_DEFAULTS.compactionKeepLast,).toBe(10,);
    expect(PROMPT_DEFAULTS.compactionThreshold,).toBe(0.85,);

    expect(clampCompactionKeepLast(undefined,),).toBe(10,);
    expect(clampCompactionKeepLast(Number.NaN,),).toBe(10,);
    expect(clampCompactionKeepLast(-2,),).toBe(COMPACTION_KEEP_LAST_BOUNDS.min,);
    expect(clampCompactionKeepLast(2.9,),).toBe(2,);
    expect(clampCompactionKeepLast(9_999,),).toBe(COMPACTION_KEEP_LAST_BOUNDS.max,);

    expect(clampCompactionThreshold(undefined,),).toBe(0.85,);
    expect(clampCompactionThreshold(Number.NaN,),).toBe(0.85,);
    expect(clampCompactionThreshold(0,),).toBe(COMPACTION_THRESHOLD_BOUNDS.min,);
    expect(clampCompactionThreshold(1,),).toBe(COMPACTION_THRESHOLD_BOUNDS.max,);
    expect(clampCompactionThreshold(0.6,),).toBe(0.6,);
  });
});

describe("recommendedContextTokens", () => {
  test("defaults to auto so the registered model window wins", () => {
    expect(PROMPT_DEFAULTS.recommendedContextTokens,).toBe(RECOMMENDED_CONTEXT_AUTO,);
    expect(new PromptSection().recommendedContextTokens,).toBe(RECOMMENDED_CONTEXT_AUTO,);
  });

  test("clamps explicit desired windows and treats 0/non-finite as auto", () => {
    expect(clampRecommendedContextTokens(4096,),).toBe(4096,);
    expect(clampRecommendedContextTokens(10,),).toBe(RECOMMENDED_CONTEXT_BOUNDS.min,);
    expect(clampRecommendedContextTokens(RECOMMENDED_CONTEXT_BOUNDS.max + 1,),).toBe(RECOMMENDED_CONTEXT_BOUNDS.max,);
    expect(clampRecommendedContextTokens(0,),).toBe(RECOMMENDED_CONTEXT_AUTO,);
    expect(clampRecommendedContextTokens(Number.NaN,),).toBe(RECOMMENDED_CONTEXT_AUTO,);
    expect(clampRecommendedContextTokens(256.9,),).toBe(1024,);
  });
});

describe("per-world context-share ratio (theme-4 AC5)", () => {
  test("neutral ratio keeps the configured budget", () => {
    expect(effectivePromptBudget(1024, 1,),).toBe(1024,);
    expect(effectivePromptBudget(1024, undefined,),).toBe(1024,);
    expect(effectivePromptBudget(1024, null,),).toBe(1024,);
  });

  test("ratio scales the budget within the global ceiling", () => {
    expect(effectivePromptBudget(1024, 0.5,),).toBe(512,);
    expect(effectivePromptBudget(1024, 2,),).toBe(2048,);
  });

  test("ratio of 0 clamps to the ratio floor, never to zero tokens", () => {
    expect(clampPromptRatio(0,),).toBe(PROMPT_RATIO_BOUNDS.min,);
    expect(effectivePromptBudget(1024, 0,),).toBe(Math.floor(1024 * PROMPT_RATIO_BOUNDS.min,),);
  });

  test("negative ratios clamp to the ratio floor", () => {
    expect(clampPromptRatio(-1,),).toBe(PROMPT_RATIO_BOUNDS.min,);
    expect(effectivePromptBudget(1024, -10,),).toBe(Math.floor(1024 * PROMPT_RATIO_BOUNDS.min,),);
  });

  test("ratios above the max clamp, and the budget ceiling still holds", () => {
    expect(clampPromptRatio(8,),).toBe(PROMPT_RATIO_BOUNDS.max,);
    // 1024 * 4 stays in bounds…
    expect(effectivePromptBudget(1024, 8,),).toBe(4096,);
    // …but a huge ratio can never exceed PROMPT_BUDGET_BOUNDS.max.
    expect(effectivePromptBudget(8192, 1e9,),).toBe(PROMPT_BUDGET_BOUNDS.max,);
    expect(effectivePromptBudget(4096, 100,),).toBe(PROMPT_BUDGET_BOUNDS.max,);
  });

  test("non-finite ratios fall back to neutral", () => {
    expect(clampPromptRatio(Number.NaN,),).toBe(PROMPT_RATIO_DEFAULT,);
    expect(clampPromptRatio(Number.POSITIVE_INFINITY,),).toBe(PROMPT_RATIO_DEFAULT,);
    expect(effectivePromptBudget(1024, Number.NaN,),).toBe(1024,);
  });

  test("fractional products floor back into integer token budgets", () => {
    expect(effectivePromptBudget(1024, 0.25,),).toBe(256,);
    expect(effectivePromptBudget(1000, 0.5,),).toBe(500,);
    expect(effectivePromptBudget(1023, 0.3,),).toBe(Math.floor(1023 * 0.3,),);
  });

  test("scale-then-clamp: the unconfigured base still respects the ratio", () => {
    // Base undefined → historical default 1024, then scaled + clamped.
    expect(effectivePromptBudget(undefined, 2,),).toBe(2048,);
  });
});

describe("prompt config integration", () => {
  test("defaults validate and register env vars + json schema", () => {
    const config = createConfigSchema().defaults;
    expect(() => validate(config,)).not.toThrow();
    expect(config.prompt.loreTokenBudget,).toBe(1024,);
    expect(config.prompt.recommendedContextTokens,).toBe(RECOMMENDED_CONTEXT_AUTO,);

    expect(envMap().PROMPT_LORETOKENBUDGET,).toBe("prompt.loreTokenBudget",);
    expect(envMap().PROMPT_MEMORYTOKENBUDGET,).toBe("prompt.memoryTokenBudget",);
    expect(envMap().PROMPT_RECOMMENDEDCONTEXTTOKENS,).toBe("prompt.recommendedContextTokens",);

    const schema = jsonSchema();
    expect(schema.properties,).toHaveProperty("prompt",);
  });

  test("out-of-bounds budgets fail load-time validation", () => {
    const config = createConfigSchema().defaults;
    const broken = structuredClone(config,) as typeof config;
    broken.prompt.loreTokenBudget = 10;
    expect(() => validate(broken,)).toThrow(/prompt\.loreTokenBudget/,);

    const brokenMemory = structuredClone(config,) as typeof config;
    brokenMemory.prompt.memoryTokenBudget = PROMPT_BUDGET_BOUNDS.max + 1;
    expect(() => validate(brokenMemory,)).toThrow(/prompt\.memoryTokenBudget/,);

    const brokenWindow = structuredClone(config,) as typeof config;
    brokenWindow.prompt.recommendedContextTokens = RECOMMENDED_CONTEXT_BOUNDS.min - 1;
    expect(() => validate(brokenWindow,)).toThrow(/prompt\.recommendedContextTokens/,);

    const hugeWindow = structuredClone(config,) as typeof config;
    hugeWindow.prompt.recommendedContextTokens = RECOMMENDED_CONTEXT_BOUNDS.max + 1;
    expect(() => validate(hugeWindow,)).toThrow(/prompt\.recommendedContextTokens/,);
  });

  test("promptMeta documents the context window key", () => {
    expect(promptMeta.properties.loreTokenBudget.default,).toBe(1024,);
    expect(promptMeta.properties.memoryTokenBudget.default,).toBe(1024,);
    expect(promptMeta.properties.itemsTokenBudget.default,).toBe(1024,);
    expect(promptMeta.properties.recommendedContextTokens.default,).toBe(RECOMMENDED_CONTEXT_AUTO,);
    expect(promptMeta.required,).toEqual([
      "loreTokenBudget",
      "memoryTokenBudget",
      "itemsTokenBudget",
      "recommendedContextTokens",
      "loreMaxCandidates",
      "loreMaxSteerings",
      "loreMaxConvergentEvents",
      "memoryFetchLimit",
      "memoryOtherParticipantLimit",
      "memorySemanticWindowMessages",
      "memorySemanticMinScore",
      "compactionModelRole",
      "compactionStrategy",
      "compactionKeepLast",
      "compactionThreshold",
      "lorePrefilter",
    ],);
  });

  test("injected caps round-trip and reject nonsense values", () => {
    const prompt = new PromptSection({
      loreMaxCandidates: 42,
      loreMaxSteerings: -1,
      memoryFetchLimit: 7.9,
      memorySemanticMinScore: 0.7,
      compactionModelRole: "general",
    },);
    expect(prompt.loreMaxCandidates,).toBe(42,);
    expect(prompt.loreMaxSteerings,).toBe(0,);
    expect(prompt.memoryFetchLimit,).toBe(7,);
    expect(prompt.memorySemanticMinScore,).toBe(0.7,);
    expect(prompt.compactionModelRole,).toBe("general",);

    const fallback = new PromptSection({ compactionModelRole: "nope" as never, },);
    expect(fallback.compactionModelRole,).toBe(PROMPT_DEFAULTS.compactionModelRole,);

    const compaction = new PromptSection({
      compactionStrategy: "truncate",
      compactionKeepLast: 4,
      compactionThreshold: 0.6,
    },);
    expect(compaction.compactionStrategy,).toBe("truncate",);
    expect(compaction.compactionKeepLast,).toBe(4,);
    expect(compaction.compactionThreshold,).toBe(0.6,);

    const badStrategy = new PromptSection({ compactionStrategy: "nope" as never, },);
    expect(badStrategy.compactionStrategy,).toBe(PROMPT_DEFAULTS.compactionStrategy,);
    expect(new PromptSection({ compactionKeepLast: -5, },).compactionKeepLast,).toBe(0,);
    expect(new PromptSection({ compactionThreshold: 2, },).compactionThreshold,).toBe(0.99,);

    const brokenStrategy = structuredClone(createConfigSchema().defaults,) as {
      prompt: { compactionStrategy: unknown };
    };
    brokenStrategy.prompt.compactionStrategy = "bogus";
    expect(() => validate(brokenStrategy as never,)).toThrow(/prompt\.compactionStrategy/,);

    const brokenKeep = structuredClone(createConfigSchema().defaults,) as { prompt: { compactionKeepLast: number } };
    brokenKeep.prompt.compactionKeepLast = -1;
    expect(() => validate(brokenKeep as never,)).toThrow(/prompt\.compactionKeepLast/,);

    const brokenThreshold = structuredClone(createConfigSchema().defaults,) as {
      prompt: { compactionThreshold: number };
    };
    brokenThreshold.prompt.compactionThreshold = 1.5;
    expect(() => validate(brokenThreshold as never,)).toThrow(/prompt\.compactionThreshold/,);

    const off = new PromptSection({ lorePrefilter: "off", },);
    expect(off.lorePrefilter,).toBe("off",);
    const prefilterFallback = new PromptSection({ lorePrefilter: "bogus" as never, },);
    expect(prefilterFallback.lorePrefilter,).toBe(PROMPT_DEFAULTS.lorePrefilter,);

    const brokenPrefilter = structuredClone(createConfigSchema().defaults,) as { prompt: { lorePrefilter: unknown } };
    brokenPrefilter.prompt.lorePrefilter = "bogus";
    expect(() => validate(brokenPrefilter as never,)).toThrow(/prompt\.lorePrefilter/,);
  });
});

describe("lore prefilter mode guard", () => {
  test("every declared mode passes the guard", () => {
    for (const mode of ["auto", "off",] as const) {
      expect(isLorePrefilterMode(mode,),).toBe(true,);
    }
  });

  test("near-misses and non-strings fail the guard", () => {
    const misses: unknown[] = [
      "Auto",
      "AUTO",
      "Off",
      "auto ",
      " auto",
      "autto",
      "on",
      "",
      null,
      undefined,
      0,
      1,
      true,
      {},
      ["auto",],
    ];

    for (const value of misses) {
      expect(isLorePrefilterMode(value,),).toBe(false,);
    }
  });

  test("the guard narrows to a member of the declared mode set", () => {
    const value: unknown = "off";
    if (isLorePrefilterMode(value,)) {
      expect(["auto", "off",],).toContain(value,);
    } else {
      throw new Error("guard rejected a declared mode",);
    }
  });
});
