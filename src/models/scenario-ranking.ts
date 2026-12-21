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
import { toDate, } from "../utils/date";
import type { ModelIdentity, } from "./model-identity";
import { parseModelIdentity, parseSubjectKey, sameModel, } from "./model-identity";
import { parseMetric, storedMetricNames, } from "./ranking-metric";
import { latestRankings, } from "./rankings";
import { separable, } from "./reaction-score";

/** Ranking row fields this resolver reads (structural subset of the stored row). */
interface ScenarioRankingRow {
  subject_key: string;
  metric: string;
  value: number;
  source: string;
  expires_at: string | null;
  meta: string;
}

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

/** Reaction grades key subjects on provider|model_id; other metrics use model identity alone. */
function rankedSubject(subjectKey: string, metric: string,): { identity: ModelIdentity; provider: string | null } {
  const identity = parseModelIdentity(subjectKey,);
  if (parseMetric(metric,).canonical !== "chat/reaction_rate") { return { identity, provider: null, }; }
  return { identity, provider: parseSubjectKey(subjectKey,).provider ?? null, };
}

/** Published, finite reaction signal; null when the grade cannot be routed on. */
function reactionSignal(row: ScenarioRankingRow,): { score: number; stdError: number } | null {
  const meta = jsonParseOr<{ published?: unknown; std_error?: unknown }>(row.meta ?? "", {},);
  if (meta.published !== true || typeof meta.std_error !== "number" || !Number.isFinite(meta.std_error,)) {
    return null;
  }

  return { score: row.value, stdError: meta.std_error, };
}

/** True when a better rank is statistically inseparable from the incumbent, so it must not replace it. */
function inseparableImprovement(
  better: boolean,
  signal: { score: number; stdError: number } | null,
  bestSignal: { score: number; stdError: number } | null,
): boolean {
  return better && signal !== null && bestSignal !== null &&
    !separable(
      { score: signal.score, stdError: signal.stdError, published: true, sampleSize: 0, },
      { score: bestSignal.score, stdError: bestSignal.stdError, published: true, sampleSize: 0, },
    );
}

/** Rows for one preference, including the legacy metric names older writers stored. */
async function rankingRows(
  db: Kysely<DB>,
  scope: ScenarioRanking["scope"],
  metric: string,
): Promise<ScenarioRankingRow[]> {
  const rows: ScenarioRankingRow[] = [];
  for (const name of storedMetricNames(metric,)) {
    rows.push(...await latestRankings(db, { scope, metric: name, },),);
  }

  return rows;
}

/** Best admissible candidate for one metric; null when no row matches. */
function bestForMetric(
  candidates: readonly string[],
  rows: readonly ScenarioRankingRow[],
  metric: string,
): ScenarioRecommendation | null {
  const now = Date.now();
  const isReaction = parseMetric(metric,).canonical === "chat/reaction_rate";
  let best: ScenarioRecommendation | null = null;
  let bestSignal: { score: number; stdError: number } | null = null;

  for (const candidate of candidates) {
    const identity = parseModelIdentity(candidate,);
    for (const row of rows) {
      if (row.expires_at !== null && toDate(row.expires_at,).getTime() <= now) { continue; }
      const { identity: subject, provider, } = rankedSubject(row.subject_key, metric,);
      if (!sameModel(identity, subject,)) { continue; }

      // Unpublished or unusable grades are evidence-free: never route on them.
      let signal: { score: number; stdError: number } | null = null;
      if (isReaction) {
        signal = reactionSignal(row,);
        if (signal === null) { continue; }
      }

      const better = best === null || row.value > (best.value ?? Number.NEGATIVE_INFINITY);
      if (inseparableImprovement(better, signal, bestSignal,)) { break; }

      if (better) {
        best = {
          modelId: candidate,
          provider,
          metric,
          value: row.value,
          source: row.source,
          bypassed: false,
        };

        bestSignal = signal;
      }

      break;
    }
  }

  return best;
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
    const rows = await rankingRows(db, spec.scope, metric,);
    if (rows.length === 0) { continue; }
    const best = bestForMetric(candidates, rows, metric,);
    if (best !== null) { return best; }
  }

  return null;
}
