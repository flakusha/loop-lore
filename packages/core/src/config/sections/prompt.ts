// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 290

// src/config/sections/prompt.ts — Prompt-assembly budget config section
//
// Replaces the hardcoded 1024-token caps in the lore, memories, and items
// prompt sections (1.0.0 THEME 4 AC5 slice): operators tune how many tokens
// world lore, injected memories, and carried/visible items may occupy. Values outside the
// bounds are rejected at load (validate) and clamped defensively at
// construction, so a hand-built Config can never explode a prompt either.

/** Inclusive bounds for every prompt token budget. */
export const PROMPT_BUDGET_BOUNDS = {
  min: 128,
  max: 8192,
} as const;

/** Historical hardcoded cap — kept as the default so behavior is unchanged until configured. */
export const PROMPT_TOKEN_CAP_DEFAULT = 1024;

/** 0 keeps the auto behavior: follow the registered model window (32K fallback). */
export const RECOMMENDED_CONTEXT_AUTO = 0;

/** Bounds for an explicit operator-set desired context window. */
export const RECOMMENDED_CONTEXT_BOUNDS = {
  min: 1024,
  max: 2_000_000,
} as const;

/**
 * Clamp an explicit desired context window; non-positive/non-finite means auto.
 * @param value - configured token count (0/unset keeps auto behavior)
 * @returns 0 for auto, otherwise an integer inside the bounds
 */
export function clampRecommendedContextTokens(value: number | undefined | null,): number {
  if (typeof value !== "number" || !Number.isFinite(value,) || value <= 0) {
    return RECOMMENDED_CONTEXT_AUTO;
  }

  return Math.min(
    RECOMMENDED_CONTEXT_BOUNDS.max,
    Math.max(RECOMMENDED_CONTEXT_BOUNDS.min, Math.floor(value,),),
  );
}

/**
 * Clamp a token budget into {@link PROMPT_BUDGET_BOUNDS}; non-finite values
 * fall back to the historical default.
 * @param value - configured budget (may be out of bounds or non-numeric)
 * @returns the clamped budget, always within bounds
 */
export function clampPromptBudget(value: number | undefined | null,): number {
  if (typeof value !== "number" || !Number.isFinite(value,)) {
    return PROMPT_TOKEN_CAP_DEFAULT;
  }

  return Math.min(PROMPT_BUDGET_BOUNDS.max, Math.max(PROMPT_BUDGET_BOUNDS.min, Math.floor(value,),),);
}

/** Upper bound for any configurable count cap (candidates, rows, steerings). */
export const PROMPT_COUNT_MAX = 100_000;

/**
 * Clamp a configurable count cap to a non-negative integer; non-finite
 * values fall back to the shipped default.
 * @param value - configured cap
 * @param fallback - default used for unset/non-finite values
 * @param max - inclusive upper bound
 * @returns integer in [0, max]
 */
export function clampPromptCount(
  value: number | undefined | null,
  fallback: number,
  max = PROMPT_COUNT_MAX,
): number {
  if (typeof value !== "number" || !Number.isFinite(value,)) {
    return fallback;
  }

  return Math.min(max, Math.max(0, Math.floor(value,),),);
}

/** Model role the context compactor asks for its LLM summary. */
export type CompactionModelRole = "general" | "aux";

/** Selectable compaction model roles; `aux` is the cheap default. */
export const COMPACTION_MODEL_ROLES: readonly CompactionModelRole[] = ["aux", "general",];

/**
 * Narrow an arbitrary config value to a {@link CompactionModelRole}.
 * @param value - candidate value
 * @returns true when the value is a known role
 */
export function isCompactionModelRole(value: unknown,): value is CompactionModelRole {
  return value === "aux" || value === "general";
}

/** Compaction strategy: summarize older history, drop it, or slide the window. */
export type CompactionStrategy = "sliding" | "summarize" | "truncate";

/** Selectable compaction strategies; `summarize` preserves the shipped default. */
export const COMPACTION_STRATEGIES: readonly CompactionStrategy[] = ["summarize", "sliding", "truncate",];

/**
 * Narrow an arbitrary config value to a {@link CompactionStrategy}.
 * @param value - candidate value
 * @returns true when the value is a known strategy
 */
export function isCompactionStrategy(value: unknown,): value is CompactionStrategy {
  return value === "summarize" || value === "sliding" || value === "truncate";
}

/** Bounds for the lossless recent-message window kept verbatim on compaction. */
export const COMPACTION_KEEP_LAST_BOUNDS = {
  min: 0,
  max: 1000,
} as const;

/** Bounds for the fill fraction at which compaction triggers. */
export const COMPACTION_THRESHOLD_BOUNDS = {
  min: 0.1,
  max: 0.99,
} as const;

/**
 * Clamp the recent-message window into {@link COMPACTION_KEEP_LAST_BOUNDS}.
 * @param value - configured keep-last count
 * @param fallback - default used for unset/non-finite values
 * @returns integer in bounds
 */
export function clampCompactionKeepLast(
  value: number | undefined | null,
  fallback = 10,
): number {
  if (typeof value !== "number" || !Number.isFinite(value,)) { return fallback; }
  return Math.min(COMPACTION_KEEP_LAST_BOUNDS.max, Math.max(COMPACTION_KEEP_LAST_BOUNDS.min, Math.floor(value,),),);
}

/**
 * Clamp the compaction trigger threshold into {@link COMPACTION_THRESHOLD_BOUNDS}.
 * @param value - configured fraction of the budget (0-1)
 * @param fallback - default used for unset/non-finite values
 * @returns fraction in bounds
 */
export function clampCompactionThreshold(
  value: number | undefined | null,
  fallback = 0.85,
): number {
  if (typeof value !== "number" || !Number.isFinite(value,)) { return fallback; }
  return Math.min(COMPACTION_THRESHOLD_BOUNDS.max, Math.max(COMPACTION_THRESHOLD_BOUNDS.min, value,),);
}
/** FTS5 lore-prefilter mode: `auto` uses the index, `off` admits all loaded rows under the limiter cap. */
export type LorePrefilterMode = "auto" | "off";

/** Selectable lore-prefilter modes; `auto` is the default. */
const LORE_PREFILTER_MODES: readonly LorePrefilterMode[] = ["auto", "off",];

/**
 * Narrow an arbitrary config value to a {@link LorePrefilterMode}.
 * @param value - candidate value
 * @returns true when the value is a known mode
 */
export function isLorePrefilterMode(value: unknown,): value is LorePrefilterMode {
  return value === "auto" || value === "off";
}

/** Inclusive bounds for the per-world prompt-budget context-share ratio. */
export const PROMPT_RATIO_BOUNDS = {
  min: 0.25,
  max: 4,
} as const;

/** Neutral ratio — a world without an explicit share consumes the config budgets as-is. */
export const PROMPT_RATIO_DEFAULT = 1;

/**
 * Clamp a per-world context-share ratio into {@link PROMPT_RATIO_BOUNDS};
 * non-finite values fall back to {@link PROMPT_RATIO_DEFAULT}.
 * @param value - stored ratio (may be out of bounds or non-numeric)
 * @returns the clamped ratio, always within bounds
 */
export function clampPromptRatio(value: number | undefined | null,): number {
  if (typeof value !== "number" || !Number.isFinite(value,)) {
    return PROMPT_RATIO_DEFAULT;
  }

  return Math.min(PROMPT_RATIO_BOUNDS.max, Math.max(PROMPT_RATIO_BOUNDS.min, value,),);
}

/**
 * Compose the global clamped budget with a per-world context-share ratio.
 * Order is SCALE-THEN-CLAMP: the config budget is the authoritative hard
 * ceiling, the world ratio only scales within it, and the product is re-clamped
 * so no ratio can push a section outside {@link PROMPT_BUDGET_BOUNDS}. Clamping
 * first (clamp → scale) could overflow the bounds with ratio > 1.
 * @param baseBudget - configured section budget (clamped internally)
 * @param ratio - per-world share (clamped internally)
 * @returns the effective budget, always within bounds
 */
export function effectivePromptBudget(
  baseBudget: number | undefined | null,
  ratio: number | undefined | null,
): number {
  return clampPromptBudget(clampPromptBudget(baseBudget,) * clampPromptRatio(ratio,),);
}

export const PROMPT_DEFAULTS = {
  loreTokenBudget: PROMPT_TOKEN_CAP_DEFAULT,
  memoryTokenBudget: PROMPT_TOKEN_CAP_DEFAULT,
  itemsTokenBudget: PROMPT_TOKEN_CAP_DEFAULT,
  recommendedContextTokens: RECOMMENDED_CONTEXT_AUTO,
  // Candidate/cap defaults mirror the historical hardcoded limits so
  // behavior is unchanged until an operator configures them.
  loreMaxCandidates: 1000,
  loreMaxSteerings: 5,
  loreMaxConvergentEvents: 10,
  memoryFetchLimit: 50,
  memoryOtherParticipantLimit: 5,
  memorySemanticWindowMessages: 5,
  memorySemanticMinScore: 0.3,
  compactionModelRole: "aux" as CompactionModelRole,
  compactionStrategy: "summarize" as CompactionStrategy,
  compactionKeepLast: 10,
  compactionThreshold: 0.85,
  lorePrefilter: "auto" as LorePrefilterMode,
};

/** */
export class PromptSection {
  loreTokenBudget = PROMPT_DEFAULTS.loreTokenBudget;
  memoryTokenBudget = PROMPT_DEFAULTS.memoryTokenBudget;
  itemsTokenBudget = PROMPT_DEFAULTS.itemsTokenBudget;
  recommendedContextTokens = PROMPT_DEFAULTS.recommendedContextTokens;
  loreMaxCandidates = PROMPT_DEFAULTS.loreMaxCandidates;
  loreMaxSteerings = PROMPT_DEFAULTS.loreMaxSteerings;
  loreMaxConvergentEvents = PROMPT_DEFAULTS.loreMaxConvergentEvents;
  memoryFetchLimit = PROMPT_DEFAULTS.memoryFetchLimit;
  memoryOtherParticipantLimit = PROMPT_DEFAULTS.memoryOtherParticipantLimit;
  memorySemanticWindowMessages = PROMPT_DEFAULTS.memorySemanticWindowMessages;
  memorySemanticMinScore = PROMPT_DEFAULTS.memorySemanticMinScore;
  compactionModelRole = PROMPT_DEFAULTS.compactionModelRole;
  compactionStrategy = PROMPT_DEFAULTS.compactionStrategy;
  compactionKeepLast = PROMPT_DEFAULTS.compactionKeepLast;
  compactionThreshold = PROMPT_DEFAULTS.compactionThreshold;
  lorePrefilter = PROMPT_DEFAULTS.lorePrefilter;

  /**
   * @param overrides - partial overrides; each budget is clamped into bounds
   */
  constructor(overrides?: Partial<PromptSection>,) {
    Object.assign(this, overrides,);
    this.loreTokenBudget = clampPromptBudget(this.loreTokenBudget,);
    this.memoryTokenBudget = clampPromptBudget(this.memoryTokenBudget,);
    this.itemsTokenBudget = clampPromptBudget(this.itemsTokenBudget,);
    this.recommendedContextTokens = clampRecommendedContextTokens(this.recommendedContextTokens,);
    this.loreMaxCandidates = clampPromptCount(this.loreMaxCandidates, PROMPT_DEFAULTS.loreMaxCandidates,);
    this.loreMaxSteerings = clampPromptCount(this.loreMaxSteerings, PROMPT_DEFAULTS.loreMaxSteerings, 100,);
    this.loreMaxConvergentEvents = clampPromptCount(
      this.loreMaxConvergentEvents,
      PROMPT_DEFAULTS.loreMaxConvergentEvents,
      1000,
    );
    this.memoryFetchLimit = clampPromptCount(this.memoryFetchLimit, PROMPT_DEFAULTS.memoryFetchLimit,);
    this.memoryOtherParticipantLimit = clampPromptCount(
      this.memoryOtherParticipantLimit,
      PROMPT_DEFAULTS.memoryOtherParticipantLimit,
      100,
    );
    this.memorySemanticWindowMessages = clampPromptCount(
      this.memorySemanticWindowMessages,
      PROMPT_DEFAULTS.memorySemanticWindowMessages,
      50,
    );
    this.memorySemanticMinScore = clampPromptRatio(this.memorySemanticMinScore,);
    if (!isCompactionModelRole(this.compactionModelRole,)) {
      this.compactionModelRole = PROMPT_DEFAULTS.compactionModelRole;
    }
    if (!isCompactionStrategy(this.compactionStrategy,)) {
      this.compactionStrategy = PROMPT_DEFAULTS.compactionStrategy;
    }
    this.compactionKeepLast = clampCompactionKeepLast(
      this.compactionKeepLast,
      PROMPT_DEFAULTS.compactionKeepLast,
    );
    this.compactionThreshold = clampCompactionThreshold(
      this.compactionThreshold,
      PROMPT_DEFAULTS.compactionThreshold,
    );
    if (!isLorePrefilterMode(this.lorePrefilter,)) {
      this.lorePrefilter = PROMPT_DEFAULTS.lorePrefilter;
    }
  }
}

export type PromptConfig = PromptSection;

export const promptMeta = {
  type: "object" as const,
  description: "Prompt-assembly token budgets",
  properties: {
    loreTokenBudget: {
      type: "integer",
      default: PROMPT_DEFAULTS.loreTokenBudget,
      description:
        `Token budget for the world-lore prompt section (${PROMPT_BUDGET_BOUNDS.min}-${PROMPT_BUDGET_BOUNDS.max}); ` +
        "constant entries are pinned, the rest compete by priority",
    },
    memoryTokenBudget: {
      type: "integer",
      default: PROMPT_DEFAULTS.memoryTokenBudget,
      description: `Token budget for injected memories (${PROMPT_BUDGET_BOUNDS.min}-${PROMPT_BUDGET_BOUNDS.max}); ` +
        "pinned memories are never dropped",
    },
    itemsTokenBudget: {
      type: "integer",
      default: PROMPT_DEFAULTS.itemsTokenBudget,
      description:
        `Token budget for the carried/visible items prompt section (${PROMPT_BUDGET_BOUNDS.min}-${PROMPT_BUDGET_BOUNDS.max}); ` +
        "lines beyond the cap are dropped in render order",
    },
    recommendedContextTokens: {
      type: "integer",
      default: PROMPT_DEFAULTS.recommendedContextTokens,
      description: `Desired chat context window in tokens (0 = follow the registered model window; ` +
        `${RECOMMENDED_CONTEXT_BOUNDS.min}-${RECOMMENDED_CONTEXT_BOUNDS.max} caps it explicitly; ` +
        "32K fallback when the model window is unknown)",
    },
    loreMaxCandidates: {
      type: "integer",
      default: PROMPT_DEFAULTS.loreMaxCandidates,
      description: "Maximum lore entries loaded per section before budget admission",
    },
    loreMaxSteerings: {
      type: "integer",
      default: PROMPT_DEFAULTS.loreMaxSteerings,
      description: "Maximum steering entries injected per prompt",
    },
    loreMaxConvergentEvents: {
      type: "integer",
      default: PROMPT_DEFAULTS.loreMaxConvergentEvents,
      description: "Maximum convergent timeline events injected per prompt",
    },
    memoryFetchLimit: {
      type: "integer",
      default: PROMPT_DEFAULTS.memoryFetchLimit,
      description: "Maximum candidate memories fetched for the speaking actor",
    },
    memoryOtherParticipantLimit: {
      type: "integer",
      default: PROMPT_DEFAULTS.memoryOtherParticipantLimit,
      description: "Maximum candidate memories fetched per non-speaking participant",
    },
    memorySemanticWindowMessages: {
      type: "integer",
      default: PROMPT_DEFAULTS.memorySemanticWindowMessages,
      description: "Recent messages embedded as the semantic-recall query",
    },
    memorySemanticMinScore: {
      type: "number",
      default: PROMPT_DEFAULTS.memorySemanticMinScore,
      description: "Minimum cosine score for a semantically recalled memory (0-1)",
    },
    compactionModelRole: {
      type: "string",
      enum: COMPACTION_MODEL_ROLES,
      default: PROMPT_DEFAULTS.compactionModelRole,
      description: "Model role for LLM context compaction summaries (aux = cheap)",
    },
    compactionStrategy: {
      type: "string",
      enum: COMPACTION_STRATEGIES,
      default: PROMPT_DEFAULTS.compactionStrategy,
      description: "History compaction strategy: summarize (fold older turns into a summary), " +
        "truncate (drop older turns), or sliding (drop oldest until under threshold)",
    },
    compactionKeepLast: {
      type: "integer",
      default: PROMPT_DEFAULTS.compactionKeepLast,
      description:
        `Most-recent messages preserved verbatim when compacting (${COMPACTION_KEEP_LAST_BOUNDS.min}-${COMPACTION_KEEP_LAST_BOUNDS.max})`,
    },
    compactionThreshold: {
      type: "number",
      default: PROMPT_DEFAULTS.compactionThreshold,
      description:
        `Fraction of the token budget at which compaction triggers (${COMPACTION_THRESHOLD_BOUNDS.min}-${COMPACTION_THRESHOLD_BOUNDS.max})`,
    },
    lorePrefilter: {
      type: "string",
      enum: LORE_PREFILTER_MODES,
      default: PROMPT_DEFAULTS.lorePrefilter,
      description: "FTS5 lore prefilter mode: auto uses the index, off admits loaded candidates under the cap",
    },
  },
  required: [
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
  ] as const,
};
