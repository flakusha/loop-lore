// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Scenario → model ranking: pick the best-ranked candidate model for a
 * named use case. An explicit operator/model override bypasses ranking.
 *
 * ponytail: substring identity match, same compromise as fit-lookup and
 * global-score; replace with a shared model-identity map when provider
 * catalogs standardize.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { jsonParseOr, } from "../utils";
import { toDate, } from "../utils/date";
import { latestRankings, } from "./rankings";
import { separable, } from "./reaction-score";

/**
 * Known scenarios and the ranking row that represents them.
 * `scope` is where the measurement lives: boards publish global rows,
 * fit/reaction grades are instance-local.
 */
export const SCENARIO_RANKINGS = {
  general: { metric: "quality_score", scope: "global", },
  chat: { metric: "arena_score", scope: "global", },
  coding: { metric: "pass_at_1", scope: "global", },
  local: { metric: "fit_score", scope: "instance", },
  observed: { metric: "reaction_rate", scope: "instance", },
} as const;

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

/**
 * Canonical model identity from a ranking subject or a configured model id.
 * Strips `provider:` prefixes and qualifier suffixes; keeps the namespaced
 * identity plus its leaf so bare configured ids compare exactly, not by substring.
 */
function modelIdentity(value: string,): { full: string; leaf: string } {
  const afterScheme = value.includes(":",) ? value.slice(value.indexOf(":",) + 1,) : value;
  const segments = (afterScheme.split("|",)[0] ?? "").trim().toLowerCase().split("/",);
  const leaf = segments[segments.length - 1] ?? "";
  return { full: segments.join("/",), leaf, };
}

/** A bare configured id matches a namespaced ranking subject by exact leaf, never substring. */
function sameModel(candidate: { full: string; leaf: string }, subject: { full: string; leaf: string },): boolean {
  return subject.full === candidate.full ||
    (!candidate.full.includes("/",) && subject.leaf === candidate.leaf);
}

/** Reaction grades key subjects on provider|model_id; other metrics use model identity alone. */
function rankedSubject(
  subjectKey: string,
  metric: string,
): { identity: { full: string; leaf: string }; provider: string | null } {
  if (metric === "reaction_rate") {
    const separator = subjectKey.indexOf("|",);
    if (separator > 0) {
      return {
        identity: modelIdentity(subjectKey.slice(separator + 1,),),
        provider: subjectKey.slice(0, separator,),
      };
    }
  }

  return { identity: modelIdentity(subjectKey,), provider: null, };
}

/**
 * Resolve a model for a use-case scenario.
 *
 * Resolution order: an explicit override (when it names a candidate) wins
 * outright; otherwise the highest fresh ranking value among the candidates
 * wins. No ranking row, unknown scenario, or empty candidate list yields
 * null so callers keep their manual default.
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

  const override = opts.overrideModel?.trim();
  if (override && candidates.includes(override,)) {
    return { modelId: override, provider: null, metric: spec.metric, value: null, source: "override", bypassed: true, };
  }

  const rows = await latestRankings(db, { scope: spec.scope, metric: spec.metric, },);
  const now = Date.now();
  const isReaction = spec.metric === "reaction_rate";
  let best: ScenarioRecommendation | null = null;
  let bestSignal: { score: number; stdError: number } | null = null;

  for (const candidate of candidates) {
    const identity = modelIdentity(candidate,);
    for (const row of rows) {
      if (row.expires_at !== null && toDate(row.expires_at,).getTime() <= now) { continue; }
      const { identity: subject, provider, } = rankedSubject(row.subject_key, spec.metric,);
      if (!sameModel(identity, subject,)) { continue; }

      // Unpublished or unusable grades are evidence-free: never route on them.
      let signal: { score: number; stdError: number } | null = null;
      if (isReaction) {
        const meta = jsonParseOr<{ published?: unknown; std_error?: unknown }>(row.meta ?? "", {},);
        if (
          meta.published !== true ||
          typeof meta.std_error !== "number" || !Number.isFinite(meta.std_error,)
        ) { continue; }

        signal = { score: row.value, stdError: meta.std_error, };
      }

      const better = best === null || row.value > (best.value ?? Number.NEGATIVE_INFINITY);
      if (
        better && signal !== null && bestSignal !== null &&
        !separable(
          { score: signal.score, stdError: signal.stdError, published: true, sampleSize: 0, },
          { score: bestSignal.score, stdError: bestSignal.stdError, published: true, sampleSize: 0, },
        )
      ) { break; }

      if (better) {
        best = {
          modelId: candidate,
          provider,
          metric: spec.metric,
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
