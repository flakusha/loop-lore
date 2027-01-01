// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Process-local counters behind the opt-in `/metrics` RAG families.
 *
 * Counts only: no query text, chunk text, document/source ids, or scope ids are
 * ever stored or rendered here (RD-9). The only label is a fixed hit/no-hit
 * allowlist, so cardinality cannot grow with traffic.
 * @module observability/rag-counters
 */

/** Fixed latency buckets in seconds (Prometheus histogram convention). */
export const RAG_RETRIEVE_BUCKETS = ["0.005", "0.01", "0.025", "0.05", "0.1", "0.25", "0.5", "1", "2", "5",] as const;

/** Retrieval outcome labels; a fixed pair, never caller-supplied text. */
export const RAG_RETRIEVE_RESULTS = ["hit", "no_hit",] as const;

let documentsIngested = 0;
let chunksStored = 0;
let embedFailures = 0;
let retrieveCount = 0;
let retrieveSumSeconds = 0;
const retrieveResults = new Map<string, number>();
const bucketCounts = new Map<string, number>();

/**
 * Count one successfully ingested document and its stored chunks.
 * @param chunks - chunk rows stored for the ingested content
 */
export function recordRagIngest(chunks: number,): void {
  documentsIngested += 1;
  chunksStored += Math.max(0, chunks,);
}

/** Count one embedding failure raised during ingest (the call still fails). */
export function recordRagEmbedFailure(): void {
  embedFailures += 1;
}

/**
 * Observe one retrieval call: latency plus whether it returned any chunk.
 * @param durationMs - wall-clock duration of the call
 * @param hits - number of chunks returned (0 = no hit)
 */
export function recordRagRetrieve(durationMs: number, hits: number,): void {
  const seconds = Math.max(0, durationMs,) / 1000;
  retrieveCount += 1;
  retrieveSumSeconds += seconds;
  const result = hits > 0 ? "hit" : "no_hit";
  retrieveResults.set(result, (retrieveResults.get(result,) ?? 0) + 1,);
  for (const le of RAG_RETRIEVE_BUCKETS) {
    if (seconds <= Number(le,)) { bucketCounts.set(le, (bucketCounts.get(le,) ?? 0) + 1,); }
  }
}

/** Counter samples: ingested documents, stored chunks, embed failures. */
export function ragCounterSamples(): Array<[string, number,]> {
  return [
    ["loop_lore_rag_documents_ingested_total", documentsIngested,],
    ["loop_lore_rag_chunks_stored_total", chunksStored,],
    ["loop_lore_rag_embed_failures_total", embedFailures,],
  ];
}

/** Hit/no-hit samples in fixed label order (zero-valued labels included). */
export function ragRetrieveResultSamples(): Array<[string, number,]> {
  return RAG_RETRIEVE_RESULTS.map((label,) => [label, retrieveResults.get(label,) ?? 0,]);
}

/** Cumulative histogram samples for retrieval latency, plus sum and count. */
export function ragRetrieveLatency(): {
  buckets: Array<[string, number,]>;
  sumSeconds: number;
  count: number;
} {
  const buckets = RAG_RETRIEVE_BUCKETS.map((le,): [string, number,] => [le, bucketCounts.get(le,) ?? 0,]);
  buckets.push(["+Inf", retrieveCount,],);
  return { buckets, sumSeconds: retrieveSumSeconds, count: retrieveCount, };
}

/** Test-only seam: clear the process-local counters. */
export function resetRagCounters(): void {
  documentsIngested = 0;
  chunksStored = 0;
  embedFailures = 0;
  retrieveCount = 0;
  retrieveSumSeconds = 0;
  retrieveResults.clear();
  bucketCounts.clear();
}
