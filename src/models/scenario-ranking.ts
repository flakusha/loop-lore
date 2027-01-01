// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Scenario → model ranking: pick the best-ranked candidate model for a
 * named use case. Each scenario lists metric preferences best-first; the
 * first preference with an admissible row decides. An explicit override
 * bypasses ranking entirely.
 *
 * Identity and metric parsing come from the shared read model
 * (`model-identity`, `ranking-metric`) instead of local substring rules.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { jsonParseOr, } from "../utils";
import { parseSubjectKey, } from "./model-identity";
import { parseMetric, } from "./ranking-metric";
import { loadRankingRows, type RankingRowLike, type RankingSignal, resolveRanking, } from "./ranking-resolver";
import { separable, } from "./reaction-score";

/** One scenario's ranking preferences. */
export interface ScenarioRanking {
  /** Metric preferences, best first, as canonical `<capability>/<metric>` names. */
  metrics: readonly string[];
  /** Where the measurement lives: boards publish global rows, fit/reaction grades are instance-local. */
  scope: "global" | "instance";
}

/**
 * Known scenarios and their ordered ranking preferences. Scenario names are
 * stable config values; only the preference lists grow.
 */
export const SCENARIO_RANKINGS = {
  general: { metrics: ["general/quality_score",], scope: "global", },
  chat: { metrics: ["chat/arena_score", "general/quality_score",], scope: "global", },
  coding: { metrics: ["coding/pass_at_1",], scope: "global", },
  local: { metrics: ["hardware-fit/fit_score",], scope: "instance", },
  observed: { metrics: ["chat/reaction_rate",], scope: "instance", },
} as const satisfies Record<string, ScenarioRanking>;

export type ScenarioKey = keyof typeof SCENARIO_RANKINGS;

/** A ranking-backed model choice. `bypassed` means an override won. */
export interface ScenarioRecommendation {
  modelId: string;
  /** Provider named by a reaction-grade subject, or null when ranking cannot name one. */
  provider: string | null;
  metric: string;
  value: number | null;
  source: string;
  bypassed: boolean;
}

/** Published, finite reaction signal; null when the grade cannot be routed on. */
function reactionSignal(row: RankingRowLike,): RankingSignal | null {
  const meta = jsonParseOr<{ published?: unknown; std_error?: unknown }>(row.meta ?? "", {},);
  if (meta.published !== true || typeof meta.std_error !== "number" || !Number.isFinite(meta.std_error,)) {
    return null;
  }

  return { score: row.value, stdError: meta.std_error, };
}

/** True when a better rank is statistically inseparable from the incumbent, so it must not replace it. */
function inseparableSignal(signal: RankingSignal, incumbent: RankingSignal,): boolean {
  return !separable(
    { score: signal.score, stdError: signal.stdError, published: true, sampleSize: 0, },
    { score: incumbent.score, stdError: incumbent.stdError, published: true, sampleSize: 0, },
  );
}

/**
 * Resolve a model for a use-case scenario.
 *
 * Resolution order: an explicit override (when it names a candidate) wins
 * outright; otherwise the scenario's metric preferences are tried in order and
 * the highest fresh ranking value among the candidates wins. Expired rows and
 * unpublished reaction grades are never routed. No ranking row, unknown
 * scenario, or empty candidate list yields null so callers keep their manual
 * default.
 *
 * @param db - typed database
 * @param scenario - use-case name from {@link SCENARIO_RANKINGS}
 * @param candidates - provider model ids eligible for selection
 * @param opts - optional explicit model override (the ranking bypass)
 * @returns the recommendation, or null when nothing can be ranked
 */
export async function recommendScenarioModel(
  db: Kysely<DB>,
  scenario: string,
  candidates: readonly string[],
  opts: { overrideModel?: string | null } = {},
): Promise<ScenarioRecommendation | null> {
  const spec = SCENARIO_RANKINGS[scenario as ScenarioKey];
  if (spec === undefined || candidates.length === 0) { return null; }

  const preferences: readonly string[] = spec.metrics;
  const override = opts.overrideModel?.trim();
  if (override && candidates.includes(override,)) {
    return {
      modelId: override,
      provider: null,
      metric: preferences[0] ?? "general/quality_score",
      value: null,
      source: "override",
      bypassed: true,
    };
  }

  for (const metric of preferences) {
    const rows = await loadRankingRows(db, { scope: spec.scope, preferences: [metric,], },);
    if (rows.length === 0) { continue; }

    const isReaction = parseMetric(metric,).canonical === "chat/reaction_rate";
    const best = resolveRanking(candidates, rows, {
      preferences: [metric,],
      signalOf: isReaction ? reactionSignal : undefined,
      inseparable: inseparableSignal,
    },);

    if (best === null) { continue; }
    return {
      modelId: best.candidate,
      provider: isReaction ? parseSubjectKey(best.row.subject_key,).provider ?? null : null,
      metric,
      value: best.row.value,
      source: best.row.source,
      bypassed: false,
    };
  }

  return null;
}
