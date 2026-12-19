// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Memory Embeddings — embed, store, and semantic-recall for actor memories.
 *
 * Design:
 *   embedText(text)     — call the configured embedding provider (Ollama by
 *                         default via embedDispatch); returns a normalised
 *                         Float32Array (unit L2).
 *   storeEmbedding()    — upsert a vector blob + metadata to memory_embeddings.
 *   deleteEmbedding()  — remove vector on memory deletion.
 *   semanticRecall()    — cosine-similarity top-K over candidates; result ids
 *                         are merged with keyword-ranked list in provisionMemories.
 *                         Optional cross-encoder rerank stage (RERANK_MODEL).
 *
 * Transport: EMBEDDINGS_API selects "ollama" (default, /api/embed) or "openai"
 * (/v1/embeddings — llama.cpp / llama-swap).  OLLAMA_EMBED_MODEL overrides the
 * embedding model; EMBEDDINGS_BASE_URL overrides the endpoint base.
 *
 * Cosine similarity: dot(a,b) / (|a|*|b|).  Vectors are unit-normalised at
 * embed time, so similarity = dot product (single pass, no divide).
 */
import type { Kysely, } from "kysely";
import { loadConfig, } from "../config/load";
import type { DB, } from "../db";
import { peekHonkboxCapabilities, } from "../integrations/honkbox/capabilities";
import { resolveHonkboxEndpoint, } from "../integrations/honkbox/endpoint";
import { getLogger, } from "../logger";
import { safeFromUint8Array, } from "../utils/safe-buffer";
import { dot, embedText, resolveEmbedModel, } from "./embed-provider";
import {
  fetchMemoryTexts,
  honkboxRerankTarget,
  rerankViaLlamaCpp,
  resolveRerankModel,
} from "./rerank";

export { embedText, } from "./embed-provider";

// ── Types ──────────────────────────────────────────────────────────────────

/** */
export interface EmbeddedMemory {
  memoryId: string;
  content: string;
  vector: Float32Array;
}

/** A cosine-ranked candidate returned by semantic recall. */
export interface SemanticMatch {
  memoryId: string;
  /** Ordering score: cosine, or reranker relevance when the rerank stage ran. */
  score: number;
  /** Original cosine similarity, preserved across rerank (not comparable to `score`). */
  cosineScore: number;
}

// ── Storage ────────────────────────────────────────────────────────────────

/**
 * Upsert a vector for a memory row.
 * @param db
 * @param memoryId  Primary key of actor_memories
 * @param vector    Normalised float32 vector (any dimension)
 * @param model     Embedding model name
 * @throws {Error}
 * @returns {Promise<void>}
 */
export async function storeEmbedding(
  db: Kysely<DB>,
  memoryId: string,
  vector: Float32Array,
  model = resolveEmbedModel(),
): Promise<void> {
  const dims = vector.length;
  const uint8 = new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength,);
  const sized = safeFromUint8Array(uint8,);
  if (!sized.ok) { throw sized.error; }
  const vectorBuf = sized.buffer;
  await db
    .insertInto("memory_embeddings",)
    .values({
      memory_id: memoryId,
      model,
      dimensions: dims,
      vector_blob: vectorBuf,
      created_at: Math.floor(Date.now() / 1000,),
    },)
    .onConflict((oc,) =>
      oc.column("memory_id",).doUpdateSet({
        model,
        dimensions: dims,
        vector_blob: vectorBuf,
        created_at: Math.floor(Date.now() / 1000,),
      },)
    )
    .execute();
}

/**
 * Delete the vector row for a memory.
 * @param db
 * @param memoryId
 * @returns {Promise<void>}
 */
export async function deleteEmbedding(
  db: Kysely<DB>,
  memoryId: string,
): Promise<void> {
  await db
    .deleteFrom("memory_embeddings",)
    .where("memory_id", "=", memoryId,)
    .execute();
}

// ── Semantic Recall ───────────────────────────────────────────────────────

/**
 * Ceiling on semantic-recall candidates and topK. The default memory section
 * fetch is 50 speaker memories + 5 per other participant, so 64 keeps small
 * chats untouched while bounding vector loads and the `topK * 4` rerank
 * shortlist for large parties and unbounded search callers.
 */
export const SEMANTIC_RECALL_CAP = 64;

/**
 * Emit one metadata-only warn line when recall inputs exceed the shared cap.
 * Never includes memory content — only counts and the cap.
 * @param event - arrival/keep counts for candidates and/or topK
 */
function logRecallTruncation(
  event: {
    candidatesArrived: number;
    candidatesKept: number;
    topKArrived?: number;
    topKKept?: number;
  },
): void {
  const candidatesTruncated = event.candidatesKept < event.candidatesArrived;
  // topK clamping is a no-op when the candidate set already fits under the cap.
  const topKTruncated = candidatesTruncated && event.topKKept !== undefined &&
    event.topKArrived !== undefined && event.topKKept < event.topKArrived;

  if (!candidatesTruncated && !topKTruncated) { return; }
  const meta: Record<string, number> = {
    candidatesArrived: event.candidatesArrived,
    candidatesKept: event.candidatesKept,
    cap: SEMANTIC_RECALL_CAP,
  };

  if (topKTruncated) {
    meta.topKArrived = event.topKArrived ?? 0;
    meta.topKKept = event.topKKept ?? 0;
  }

  getLogger()
    .child({ module: "memory-embeddings", },)
    .warn(
      candidatesTruncated
        ? "semantic recall truncated: candidate tail dropped in fetch order"
        : "semantic recall truncated: topK clamped",
      meta,
    );
}

/**
 * Rank candidate memories by cosine similarity to a query vector (exact scan).
 *
 * For bounded candidate sets (≤50 from fetchActorMemories) this is fast enough.
 * If candidate sets grow, replace with an approximate method (HNSW / IVF).
 * @param candidates  Memory ids with their pre-loaded vectors
 * @param queryVec   Unit-normalised query embedding
 * @param topK      Max results to return (clamped to SEMANTIC_RECALL_CAP)
 * @param minScore  Minimum cosine similarity [0..1]; default 0.5
 * @returns {SemanticMatch[]}
 */
export function rankBySimilarity(
  candidates: { memoryId: string; vector: Float32Array }[],
  queryVec: Float32Array,
  topK = 10,
  minScore = 0.5,
): SemanticMatch[] {
  const limit = Math.min(topK, SEMANTIC_RECALL_CAP,);
  const kept = candidates.slice(0, SEMANTIC_RECALL_CAP,);
  logRecallTruncation({
    candidatesArrived: candidates.length,
    candidatesKept: kept.length,
    topKArrived: topK,
    topKKept: limit,
  },);

  return kept
    .map(({ memoryId, vector, },) => {
      const score = dot(queryVec, vector,);
      return { memoryId, score, cosineScore: score, };
    },)
    .filter((m,) => m.score >= minScore)
    .sort((a, b,) => b.score - a.score)
    .slice(0, limit,);
}

/**
 * Load stored vectors for a list of memory ids (batch fetch).
 * @param db
 * @param memoryIds
 * @throws {Error}
 * @returns {Promise<Map<string, Float32Array<ArrayBufferLike>>>}
 */
export async function getStoredVectors(
  db: Kysely<DB>,
  memoryIds: string[],
): Promise<Map<string, Float32Array>> {
  // ponytail: truncates in fetch order; rank-then-slice if candidate sets routinely exceed the cap
  const cappedIds = memoryIds.slice(0, SEMANTIC_RECALL_CAP,);
  logRecallTruncation({
    candidatesArrived: memoryIds.length,
    candidatesKept: cappedIds.length,
  },);

  if (cappedIds.length === 0) { return new Map(); }
  const rows = await db
    .selectFrom("memory_embeddings",)
    .select(["memory_id", "vector_blob",],)
    .where("memory_id", "in", cappedIds,)
    .execute();

  const map = new Map<string, Float32Array>();
  for (const row of rows) {
    const sized = safeFromUint8Array(new Uint8Array(row.vector_blob,),);
    if (!sized.ok) { throw sized.error; }
    const buf = sized.buffer;

    const dims = Math.floor(buf.byteLength / 4,);
    map.set(row.memory_id, new Float32Array(buf.buffer, buf.byteOffset, dims,),);
  }

  return map;
}

/**
 * Full semantic recall pipeline:
 *   1. embed the query text
 *   2. batch-load vectors for candidate ids
 *   3. rank by cosine similarity (minScore gates this stage)
 *   4. optional cross-encoder rerank of the shortlist (RERANK_MODEL)
 *
 * Returns ids sorted by relevance. `score` is reranker relevance when the
 * rerank stage runs; `cosineScore` always keeps the original cosine value (the
 * two are not comparable — callers with a cosine floor must read `cosineScore`).
 * @param db
 * @param candidateIds
 * @param queryText
 * @param topK
 * @param minScore
 * @throws {Error}
 * @returns {Promise<SemanticMatch[]>}
 */
export async function semanticRecall(
  db: Kysely<DB>,
  candidateIds: string[],
  queryText: string,
  topK = 10,
  minScore = 0.3,
): Promise<SemanticMatch[]> {
  if (candidateIds.length === 0) { return []; }
  // ponytail: truncates in fetch order; rank-then-slice if candidate sets routinely exceed the cap
  const cappedCandidateIds = candidateIds.slice(0, SEMANTIC_RECALL_CAP,);
  const cappedTopK = Math.min(topK, SEMANTIC_RECALL_CAP,);
  logRecallTruncation({
    candidatesArrived: candidateIds.length,
    candidatesKept: cappedCandidateIds.length,
    topKArrived: topK,
    topKKept: cappedTopK,
  },);

  /* eslint-disable no-restricted-syntax */
  const [queryVec, vectorMap,] = await Promise.all([
    embedText(queryText,),
    getStoredVectors(db, cappedCandidateIds,),
  ],);
  /* eslint-enable no-restricted-syntax */

  const candidates = Array.from(vectorMap.entries(),).map(([memoryId, vector,],) => ({
    memoryId,
    vector,
  }));

  const ranked = rankBySimilarity(candidates, queryVec, cappedTopK, minScore,);

  if (ranked.length === 0) { return ranked; }
  const config = loadConfig();
  // Explicit rerank role wins; env-only legacy setups keep working unchanged.
  const rerankModel = (await resolveRerankModel(config, db,)) ?? process.env.RERANK_MODEL;
  if (!rerankModel) { return ranked; }

  // Rerank stage: shortlist the top cosine matches, rerank via llama.cpp,
  // slice to topK.  Rerank scores are not comparable to cosine scores, so
  // minScore gates the cosine stage only.  Any failure fails open.
  const shortlist = ranked.slice(0, Math.max(cappedTopK * 4, cappedTopK,),);
  try {
    const documents = await fetchMemoryTexts(db, shortlist.map((m,) => m.memoryId),);
    // Honkbox swap: only when the cached probe proves `rerank`. Feature off
    // or no endpoint keeps the local scorer byte-identical.
    const endpoint = await resolveHonkboxEndpoint({ config, database: db, },).catch(() => undefined);
    const honkbox = honkboxRerankTarget(
      endpoint ? peekHonkboxCapabilities(endpoint.baseUrl, endpoint.apiKey,) : undefined,
      endpoint,
    );

    // `routing` lets the router order the rerank endpoint candidates for the
    // `reranking` task signal; absent it, env precedence wins unchanged.
    const hits = await rerankViaLlamaCpp(queryText, documents, {
      model: rerankModel,
      topN: cappedTopK,
      routing: config.generation.routing,
      ...(honkbox
        ? { baseUrl: honkbox.baseUrl, timeoutMs: 30_000, ...(honkbox.apiKey ? { apiKey: honkbox.apiKey, } : {}), }
        : {}),
    },);

    const reordered: SemanticMatch[] = [];
    for (const { index, score, } of hits) {
      const match = shortlist[index];
      if (!match) { throw new Error(`Rerank index ${index} outside the shortlist.`,); }
      reordered.push({ memoryId: match.memoryId, score, cosineScore: match.cosineScore, },);
    }

    return reordered.slice(0, cappedTopK,);
  } catch (error) {
    getLogger()
      .child({ module: "memory-embeddings", },)
      .debug("Rerank failed; keeping cosine order", {
        error: error instanceof Error ? error.message : String(error,),
      },);

    return ranked;
  }
}
