// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Fusion of lexical (FTS) and vector (cosine) RAG candidates.
 *
 * Two strategies share one output shape:
 *   - weighted (default): each list is max-normalized to [0, 1], then combined
 *     with the configured lexical/vector weights.
 *   - rrf: reciprocal rank fusion with the same weights, normalized by the
 *     best fused score so the result stays in [0, 1] for `minScore` gating.
 *
 * Ties always break on chunk id (code-point order) for determinism.
 */
import { RRF_K, } from "../../search/rank";
import type { FtsCandidate, RagFusionMode, RankedCandidate, VectorCandidate, } from "./types";
import {
  DEFAULT_RAG_LEXICAL_WEIGHT,
  DEFAULT_RAG_VECTOR_WEIGHT,
} from "./types";

/** Options for {@link fuseCandidates}. */
export interface FusionOptions {
  mode?: RagFusionMode;
  lexicalWeight?: number;
  vectorWeight?: number;
  topK?: number;
  /** RRF damping constant (default {@link RRF_K}). */
  rrfK?: number;
}

interface Scored {
  chunkId: string;
  score: number;
}

function weight(value: number | undefined, fallback: number,): number {
  return value !== undefined && Number.isFinite(value,) && value >= 0 ? value : fallback;
}

function maxNormalize(candidates: Scored[],): Map<string, number> {
  let max = 0;
  for (const candidate of candidates) { max = Math.max(max, candidate.score,); }
  const normalized = new Map<string, number>();
  for (const candidate of candidates) {
    normalized.set(candidate.chunkId, max > 0 ? Math.max(0, candidate.score,) / max : 0,);
  }

  return normalized;
}

function fuseWeighted(
  lexical: FtsCandidate[],
  vector: VectorCandidate[],
  lexicalWeight: number,
  vectorWeight: number,
): RankedCandidate[] {
  const lexNorm = maxNormalize(lexical,);
  const vecNorm = maxNormalize(vector,);
  const lexRaw = new Map(lexical.map((candidate,) => [candidate.chunkId, candidate.score,] as const),);
  const vecRaw = new Map(vector.map((candidate,) => [candidate.chunkId, candidate.score,] as const),);

  const ids = new Set<string>([...lexNorm.keys(), ...vecNorm.keys(),],);
  const fused: RankedCandidate[] = [];
  for (const chunkId of ids) {
    const score = lexicalWeight * (lexNorm.get(chunkId,) ?? 0) + vectorWeight * (vecNorm.get(chunkId,) ?? 0);
    if (score <= 0) { continue; }
    const candidate: RankedCandidate = { chunkId, score, };
    const cosineScore = vecRaw.get(chunkId,);
    const lexicalScore = lexRaw.get(chunkId,);
    if (cosineScore !== undefined) { candidate.cosineScore = cosineScore; }
    if (lexicalScore !== undefined) { candidate.lexicalScore = lexicalScore; }
    fused.push(candidate,);
  }

  return fused;
}

interface RrfInput {
  lexical: FtsCandidate[];
  vector: VectorCandidate[];
  lexicalWeight: number;
  vectorWeight: number;
  k: number;
}

function fuseRrf({ lexical, vector, lexicalWeight, vectorWeight, k, }: RrfInput,): RankedCandidate[] {
  const acc = new Map<string, RankedCandidate>();
  const add = (
    { chunkId, contribution, source, raw, }: {
      chunkId: string;
      contribution: number;
      source: "lexical" | "vector";
      raw: number;
    },
  ) => {
    const existing = acc.get(chunkId,) ?? { chunkId, score: 0, };
    existing.score += contribution;
    if (source === "lexical") { existing.lexicalScore = raw; }
    else { existing.cosineScore = raw; }

    acc.set(chunkId, existing,);
  };

  [...lexical,]
    .sort((a, b,) => b.score - a.score || (a.chunkId < b.chunkId ? -1 : a.chunkId > b.chunkId ? 1 : 0))
    .forEach((candidate, rank,) => {
      add({
        chunkId: candidate.chunkId,
        contribution: lexicalWeight / (k + rank + 1),
        source: "lexical",
        raw: candidate.score,
      },);
    },);

  [...vector,]
    .sort((a, b,) => b.score - a.score || (a.chunkId < b.chunkId ? -1 : a.chunkId > b.chunkId ? 1 : 0))
    .forEach((candidate, rank,) => {
      add({
        chunkId: candidate.chunkId,
        contribution: vectorWeight / (k + rank + 1),
        source: "vector",
        raw: candidate.score,
      },);
    },);

  let max = 0;
  for (const candidate of acc.values()) { max = Math.max(max, candidate.score,); }
  if (max > 0) {
    for (const candidate of acc.values()) { candidate.score /= max; }
  }

  return Array.from(acc.values(),);
}

/**
 * Fuse lexical and vector candidate lists into one ranked list.
 * @param lexical - FTS candidates
 * @param vector - cosine candidates
 * @param options - fusion mode/weights/topK
 * @returns fused candidates, deterministic for equal scores
 */
export function fuseCandidates(
  lexical: FtsCandidate[],
  vector: VectorCandidate[],
  options: FusionOptions = {},
): RankedCandidate[] {
  const lexicalWeight = weight(options.lexicalWeight, DEFAULT_RAG_LEXICAL_WEIGHT,);
  const vectorWeight = weight(options.vectorWeight, DEFAULT_RAG_VECTOR_WEIGHT,);
  const fused = options.mode === "rrf"
    ? fuseRrf({ lexical, vector, lexicalWeight, vectorWeight, k: options.rrfK ?? RRF_K, },)
    : fuseWeighted(lexical, vector, lexicalWeight, vectorWeight,);

  const ranked = fused.sort((a, b,) =>
    b.score - a.score || (a.chunkId < b.chunkId ? -1 : a.chunkId > b.chunkId ? 1 : 0)
  );

  if (options.topK !== undefined && options.topK >= 0) { return ranked.slice(0, options.topK,); }
  return ranked;
}
