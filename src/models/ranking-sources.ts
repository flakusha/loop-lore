// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Ranking source registry: who published a `model_rankings` row and how much
 * its opinion should be trusted. Pure data + lookups; no DB, no clock.
 * Unknown sources fail neutral (`benchmark`), never into a quality claim.
 */
import type { Capability, } from "./ranking-metric";

/** Trust class of a ranking source. Merging never averages across classes. */
export type RankingAuthority = "local-measured" | "benchmark" | "community" | "formula" | "official";

/** One registered ranking source. */
export interface RankingSource {
  authority: RankingAuthority;
  description: string;
  /** Capabilities this source can speak to; absent means any. */
  capabilities?: readonly Capability[];
  license?: string;
  official?: boolean;
}

/** Registry keyed by the exact `model_rankings.source` value. */
export const RANKING_SOURCES: Readonly<Record<string, RankingSource>> = {
  "loop-lore": {
    authority: "local-measured",
    description: "Grades measured on this instance (reactions, completions, tool calls).",
    capabilities: ["chat", "assistant", "tool-use",],
  },
  llmfit: {
    authority: "formula",
    description: "Hardware-fit estimate from llmfit.",
    capabilities: ["hardware-fit",],
    official: true,
  },
  lmarena: {
    authority: "community",
    description: "LMArena human-preference votes.",
    capabilities: ["chat",],
  },
  livebench: {
    authority: "benchmark",
    description: "LiveBench aggregate quality.",
    capabilities: ["general",],
  },
  livecodebench: {
    authority: "benchmark",
    description: "LiveCodeBench pass@1.",
    capabilities: ["coding",],
  },
  ugi: {
    authority: "benchmark",
    description: "UGI general-intelligence board.",
    capabilities: ["general",],
  },
  "hallucinations-leaderboard": {
    authority: "benchmark",
    description: "Hallucinations leaderboard.",
    capabilities: ["safety-refusal",],
  },
};

/**
 * Authority of a source; unknown sources are neutral benchmarks.
 * @param source - `model_rankings.source` value
 */
export function authorityOf(source: string,): RankingAuthority {
  return RANKING_SOURCES[source]?.authority ?? "benchmark";
}

/**
 * True when the source is in the registry (validation uses this).
 * @param source - `model_rankings.source` value
 */
export function isKnownSource(source: string,): boolean {
  return Object.hasOwn(RANKING_SOURCES, source,);
}

/**
 * True when an admin override switched the source off.
 * @param source - `model_rankings.source` value
 * @param overrides - document carrying the disabled source names
 */
export function isSourceDisabled(source: string, overrides: { readonly disabledSources: readonly string[] },): boolean {
  return overrides.disabledSources.includes(source,);
}
