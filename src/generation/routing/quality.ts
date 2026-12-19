// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Quality axis for routing: normalized board scores from `model_rankings`
 * plus the fallback prior for models with no board row. LiveCodeBench pass@1
 * is the authoritative board; its `percent` values normalize to 0..1.
 */

/** Fallback prior for a model with no board row (also the no-data no-op). */
export const QUALITY_PRIOR = 0.5;

/** Ranking columns this module reads (structural subset of the DB row). */
export interface QualityRankingRow {
  subject_key: string;
  value: number;
  unit: string | null;
}

/**
 * Normalize a board subject or provider model id for matching. Provider ids
 * carry a harness/vendor namespace; board subjects may carry `hf:`.
 * @param id - board subject or provider model id
 * @returns the lower-cased bare model name.
 */
function identityKey(id: string,): string {
  const bare = id.slice(id.lastIndexOf("/",) + 1,);
  return bare.replace(/^hf:/u, "",).toLowerCase();
}

/**
 * Build model-name → normalized quality from latest board rows.
 * @param rows - latest ranking rows for the authoritative board
 * @returns normalized scores keyed by normalized model name.
 */
export function boardQualityScores(rows: readonly QualityRankingRow[],): Map<string, number> {
  const scores = new Map<string, number>();
  for (const row of rows) {
    if (!Number.isFinite(row.value,)) { continue; }
    const raw = row.unit === "percent" ? row.value / 100 : row.value;
    scores.set(identityKey(row.subject_key,), Math.max(0, Math.min(1, raw,),),);
  }

  return scores;
}

/**
 * Look up one model's board score by normalized name.
 * @param scores - normalized board scores
 * @param modelId - provider model id
 * @returns the score, or undefined when the board has no row.
 */
export function qualityScoreFor(scores: ReadonlyMap<string, number>, modelId: string,): number | undefined {
  return scores.get(identityKey(modelId,),);
}

/**
 * Highest-quality-first comparator. Unknown scores use the prior, so two
 * unscored models keep their input order instead of being re-ranked.
 * @param qualityA - first model's score, or undefined when unknown
 * @param qualityB - second model's score, or undefined when unknown
 * @returns negative when A is higher, positive when B is, 0 on a tie.
 */
export function compareCandidateQuality(qualityA: number | undefined, qualityB: number | undefined,): number {
  return (qualityB ?? QUALITY_PRIOR) - (qualityA ?? QUALITY_PRIOR);
}
