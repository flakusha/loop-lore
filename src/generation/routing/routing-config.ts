// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Routing policy config. Split out of `src/config/schema/generation.ts` so the
 * router imports the shape without pulling the config barrel (which imports
 * the router's consumers). The section re-exports these types unchanged, so
 * `config.generation.routing` has exactly one definition.
 */

/** Ordering strategies the router implements. */
export type ModelRoutingStrategy = "capability-match" | "cheapest" | "fastest" | "highest-quality" | "round-robin";

/** One per-task-type override. A rule with no match never applies. */
export interface RoutingRule {
  /** `TaskType` this rule targets. */
  taskType: string;
  /** Strategy to use for matching signals. */
  strategy: ModelRoutingStrategy;
}

/**
 * Optional hard routing constraints. An absent field is unconstrained; a
 * request signal's field overrides the config field of the same name.
 */
export interface RoutingConstraints {
  /** Reject candidates priced above this USD per 1k tokens (unknown cost rejected). */
  maxCostPer1kTokens?: number;
  /** When set, only these provider instance names are eligible (empty = none). */
  allowProviders?: string[];
  /** Provider instance names that are never eligible. */
  denyProviders?: string[];
}

/** `config.generation.routing`. */
export interface GenerationRoutingConfig extends RoutingConstraints {
  /** Ordering strategy. Default `capability-match` (a no-op for unannotated models). */
  strategy: ModelRoutingStrategy;
  /** Hard cap on the fallback chain; entries past it are dropped. */
  fallbacks?: number;
  /** Advisory characteristic tie-break after hard gates; off by default. */
  characteristicTieBreak?: boolean;
  /** Emit metadata-only limit-hit warn lines; absent = off. */
  limitHitEvents?: boolean;
  /** Per-task-type strategy overrides. */
  rules?: RoutingRule[];
  /** Opt-in NSFW/refusal aggregate rankings. Default off; never a hard gate. */
  nsfwRanking?: boolean;
}
