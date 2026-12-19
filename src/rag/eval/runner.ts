// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { GoldenSuite, } from "./golden/types";
import { hitAtK, mrr, recallAtK, } from "./metrics";

export interface RunResult {
  queryId: string;
  recallAt5: number;
  mrr: number;
  hitAt1: number;
  hitAt3: number;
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
    out.push({
      queryId: q.id,
      recallAt5: recallAtK(actual, q.expectedDocIds, k,),
      mrr: mrr(actual, q.expectedDocIds,),
      hitAt1: hitAtK(actual, q.expectedDocIds, 1,),
      hitAt3: hitAtK(actual, q.expectedDocIds, 3,),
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
