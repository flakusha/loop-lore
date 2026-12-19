// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { GoldenSuite, } from "./golden/types";
import { firstRelevantRank, mrr, recallAtK, } from "./metrics";

export interface RunResult {
  queryId: string;
  recallAt5: number;
  mrr: number;
  hitAt1: number;
  hitAt3: number;
  /** 1-based rank of the first expected item, or null when none was retrieved. */
  rank: number | null;
}

/** Aggregate ranking quality over a run. */
export interface RankReport {
  total: number;
  hitAt1: number;
  hitAt3: number;
  mrr: number;
}

/**
 * Summarize per-query ranks as hit@1, hit@3 and mean reciprocal rank.
 * @param results - output of {@link runSuite}
 * @returns aggregate report; all-zero for an empty run
 */
export function summarizeRanks(results: RunResult[],): RankReport {
  if (results.length === 0) { return { total: 0, hitAt1: 0, hitAt3: 0, mrr: 0, }; }
  const hitAt1 = results.filter((result,) => result.rank === 1).length / results.length;
  const hitAt3 = results.filter((result,) => result.rank !== null && result.rank <= 3).length / results.length;
  const meanMrr = results.reduce((sum, result,) => sum + result.mrr, 0,) / results.length;
  return { total: results.length, hitAt1, hitAt3, mrr: meanMrr, };
}

export interface RunSummary {
  queries: number;
  recallAt5: number;
  mrr: number;
  hitAt1: number;
  hitAt3: number;
}

export type Retriever = (query: string,) => Promise<string[]>;

export async function runSuite(
  suite: GoldenSuite,
  retrieve: Retriever,
  k = 5,
): Promise<RunResult[]> {
  const out: RunResult[] = [];
  for (const q of suite.queries) {
    const actual = await retrieve(q.query,);
    const rank = firstRelevantRank(actual, q.expectedDocIds,);
    out.push({
      queryId: q.id,
      recallAt5: recallAtK(actual, q.expectedDocIds, k,),
      mrr: mrr(actual, q.expectedDocIds,),
      hitAt1: rank === 1 ? 1 : 0,
      hitAt3: rank !== null && rank <= 3 ? 1 : 0,
      rank,
    },);
  }

  return out;
}

/**
 * Aggregate per-query retrieval results into hit@1, hit@3, MRR and recall@5.
 * Empty runs yield zero for every metric.
 * @param results - per-query results from {@link runSuite}
 * @returns mean metrics across the suite
 */
export function summarizeRun(results: readonly RunResult[],): RunSummary {
  if (results.length === 0) {
    return { queries: 0, recallAt5: 0, mrr: 0, hitAt1: 0, hitAt3: 0, };
  }

  const mean = (values: number[],) => values.reduce((sum, value,) => sum + value, 0,) / values.length;
  return {
    queries: results.length,
    recallAt5: mean(results.map((r,) => r.recallAt5),),
    mrr: mean(results.map((r,) => r.mrr),),
    hitAt1: mean(results.map((r,) => r.hitAt1),),
    hitAt3: mean(results.map((r,) => r.hitAt3),),
  };
}
