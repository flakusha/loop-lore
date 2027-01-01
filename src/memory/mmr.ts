// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Maximal marginal relevance (MMR) reordering for semantic recall.
 *
 * Balances relevance against redundancy using stored unit-normalised vectors:
 * each next pick maximises `lambda * relevance - (1 - lambda) * maxSimilarity`
 * over already-selected items. Pure and deterministic (earliest index wins ties).
 */
import { dot, } from "./embed-provider";

/** Minimum shape needed by {@link mmrOrder}; `score` is the relevance value. */
export interface MmrItem {
  memoryId: string;
  score: number;
}

/**
 * Reorder candidates by MMR. Missing vectors contribute zero similarity.
 * @param items - candidates, typically relevance-ordered
 * @param vectors - memory id → unit vector
 * @param lambda - relevance weight in [0, 1]; 1 preserves relevance order
 * @returns reordered copy; ties keep input order
 */
export function mmrOrder<T extends MmrItem,>(
  items: readonly T[],
  vectors: ReadonlyMap<string, Float32Array>,
  lambda = 0.7,
): T[] {
  if (items.length <= 1) { return [...items,]; }
  const remaining = [...items,];
  const selected: T[] = [];
  // ponytail: O(n²) over the ≤64 recall candidate cap; revisit if the cap grows
  const maxSimilarity = (item: T,): number => {
    const vector = vectors.get(item.memoryId,);
    if (vector === undefined) { return 0; }
    let max = -Infinity;
    for (const chosen of selected) {
      const other = vectors.get(chosen.memoryId,);
      if (other === undefined) { continue; }
      const similarity = dot(vector, other,);
      if (similarity > max) { max = similarity; }
    }

    return max === -Infinity ? 0 : max;
  };

  const pickBest = (scoreOf: (item: T,) => number,): void => {
    let bestIndex = 0;
    let bestScore = -Infinity;
    for (let index = 0; index < remaining.length; index++) {
      const score = scoreOf(remaining[index]!,);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }

    selected.push(...remaining.splice(bestIndex, 1,),);
  };

  pickBest((item,) => item.score);
  while (remaining.length > 0) {
    pickBest((item,) => lambda * item.score - (1 - lambda) * maxSimilarity(item,));
  }

  return selected;
}
