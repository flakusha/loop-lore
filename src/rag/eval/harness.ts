// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG eval scoring: per-query metrics and their aggregation.
 *
 * Every function here is pure and deterministic - the retriever and the
 * clock are supplied by the caller - so metric math is unit-testable
 * without a database.
 */
import type { EvalDataset, EvalQuery, PairCounts, } from "./dataset";
import { countPairs, } from "./dataset";
import { firstRelevantRank, hitAtK, mrr, ndcgAtK, precisionAtK, recallAtK, } from "./metrics";

/** Cut-off shared by every @k metric in the eval. */
export const EVAL_K = 5;

/** One row scored against the ids a retriever returned. */
export interface QueryScore {
  id: string;
  retrieved: string[];
  recallAt5: number;
  precisionAt5: number;
  mrr: number;
  ndcgAt5: number;
  hitAt1: number;
  hitAt3: number;
  /** Share of recorded citations present in the retrieved set; null when the row cites nothing. */
  citationValidity: number | null;
  /** 1 when an unanswerable row returned nothing, 0 when it returned context; null when answerable. */
  abstention: number | null;
  latencyMs: number;
}

/** Mean metrics over a run. */
export interface EvalMetrics {
  recallAt5: number;
  precisionAt5: number;
  mrr: number;
  ndcgAt5: number;
  hitAt1: number;
  hitAt3: number;
  citationValidity: number | null;
  abstention: number | null;
}

/** Full run report. Latency is recorded but never gated (not deterministic). */
export interface EvalReport {
  dataset: string;
  k: number;
  queries: number;
  pairs: PairCounts;
  metrics: EvalMetrics;
  latency: { meanMs: number; p95Ms: number };
  perQuery: QueryScore[];
}

/**
 * Citation validity: share of cited ids that actually exist in the
 * retrieved context. Empty citations score 0 by convention (mirrors
 * `citationClickThrough`); aggregation skips rows without citations.
 * @param citedIds - ids the answer cited
 * @param retrievedIds - ids the retriever returned
 * @returns fraction in [0, 1]
 */
export function citationValidity(citedIds: readonly string[], retrievedIds: readonly string[],): number {
  if (citedIds.length === 0) { return 0; }
  const retrieved = new Set(retrievedIds,);
  return citedIds.filter((id,) => retrieved.has(id,)).length / citedIds.length;
}

/**
 * Score one query against the ids a retriever returned in rank order.
 * @param query - dataset row
 * @param retrieved - retrieved source ids, best first
 * @param latencyMs - wall time of the retrieval call
 * @param k - cut-off for the @k metrics
 * @returns per-query metrics
 */
export function scoreQuery(
  query: EvalQuery,
  retrieved: string[],
  latencyMs: number,
  k = EVAL_K,
): QueryScore {
  const expected = query.expectedDocIds;
  const grades = query.relevanceGrades ??
    Object.fromEntries(expected.map((id,) => [id, 1,] as const),);

  return {
    id: query.id,
    retrieved,
    recallAt5: recallAtK(retrieved, expected, k,),
    precisionAt5: precisionAtK(retrieved, expected, k,),
    mrr: mrr(retrieved, expected,),
    ndcgAt5: ndcgAtK(retrieved, grades, k,),
    hitAt1: firstRelevantRank(retrieved, expected,) === 1 ? 1 : 0,
    hitAt3: hitAtK(retrieved, expected, 3,),
    citationValidity: query.citations ? citationValidity(query.citations, retrieved,) : null,
    abstention: expected.length === 0 ? (retrieved.length === 0 ? 1 : 0) : null,
    latencyMs,
  };
}

/** Mean of the non-null values, or null when none are present. */
function meanOrNull(values: Array<number | null>,): number | null {
  const present = values.filter((value,): value is number => value !== null);
  if (present.length === 0) { return null; }
  return present.reduce((sum, value,) => sum + value, 0,) / present.length;
}

/** Nearest-rank p95. */
function percentile95(values: readonly number[],): number {
  if (values.length === 0) { return 0; }
  const sorted = [...values,].sort((a, b,) => a - b);
  const index = Math.max(0, Math.ceil(sorted.length * 0.95,) - 1,);
  return sorted[index] ?? 0;
}

/**
 * Aggregate per-query scores into a report.
 * @param dataset - dataset the scores came from
 * @param scores - per-query scores in dataset order
 * @param k - cut-off recorded on the report
 * @returns full report
 */
export function buildReport(dataset: EvalDataset, scores: readonly QueryScore[], k = EVAL_K,): EvalReport {
  const mean = (values: number[],) =>
    values.length === 0 ? 0 : values.reduce((sum, value,) => sum + value, 0,) / values.length;

  const latencies = scores.map((score,) => score.latencyMs);

  return {
    dataset: dataset.name,
    k,
    queries: scores.length,
    pairs: countPairs(dataset.queries,),
    metrics: {
      recallAt5: mean(scores.map((score,) => score.recallAt5),),
      precisionAt5: mean(scores.map((score,) => score.precisionAt5),),
      mrr: mean(scores.map((score,) => score.mrr),),
      ndcgAt5: mean(scores.map((score,) => score.ndcgAt5),),
      hitAt1: mean(scores.map((score,) => score.hitAt1),),
      hitAt3: mean(scores.map((score,) => score.hitAt3),),
      citationValidity: meanOrNull(scores.map((score,) => score.citationValidity),),
      abstention: meanOrNull(scores.map((score,) => score.abstention),),
    },
    latency: { meanMs: mean(latencies,), p95Ms: percentile95(latencies,), },
    perQuery: [...scores,],
  };
}
