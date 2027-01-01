// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Hybrid RAG retrieval: scoped FTS + exact cosine candidates, fused, then
 * optionally reranked and packed into a token budget.
 *
 * Every query is scope-filtered before ranking (default deny) and returns
 * citation-ready chunk records. Empty queries, missing scope, or no hits
 * return `[]` instead of throwing.
 */
import { type Kysely, sql, type SqlBool, } from "kysely";
import { estimateTokens, } from "../../chat/token-utils";
import { loadConfig, } from "../../config/load";
import type { DB, } from "../../db";
import { embedText, resolveEmbedModel, } from "../../memory/embed-provider";
import { rerankViaLlamaCpp, resolveRerankModel, } from "../../memory/rerank";
import { searchFtsCandidates, } from "./fts";
import { fuseCandidates, } from "./hybrid";
import {
  buildRetrieveScopeClause,
  DEFAULT_RAG_MAX_TOKENS,
  DEFAULT_RAG_MIN_SCORE,
  DEFAULT_RAG_TOP_K,
  type NormalizedRetrieveScope,
  normalizeRetrieveScope,
  type RagRerankFn,
  type RankedCandidate,
  type RetrievedChunk,
  type RetrieveOpts,
  type VectorCandidate,
} from "./types";
import { scanVectorCandidates, } from "./vector";

import { recordRagRetrieve, } from "../../observability/rag-counters";

/**
 * Hybrid RAG retrieval: scoped FTS + exact cosine candidates, fused, then
 * optionally reranked and packed into a token budget.
 *
 * Every query is scope-filtered before ranking (default deny) and returns
 * citation-ready chunk records. Empty queries, missing scope, or no hits
 * return `[]` instead of throwing.
 */

/** Candidate pool = requested results × this multiplier. */
const CANDIDATE_MULTIPLIER = 4;
/** Floor for the candidate pool so tiny topK values still fuse meaningfully. */
const MIN_CANDIDATE_LIMIT = 20;

interface ChunkRow {
  id: string;
  document_id: string;
  chunk_index: number;
  content: string;
  token_estimate: number;
  source_kind: string;
  source_id: string;
  title: string | null;
  source_uri: string | null;
}

function positiveInteger(value: number | undefined, fallback: number,): number {
  return value !== undefined && Number.isInteger(value,) && value > 0 ? value : fallback;
}

/**
 * Whether the scoped corpus has at least one stored vector for this model.
 * Skipping the query embedder keeps lexical-only corpora off the network.
 * @param db - typed Kysely instance
 * @param scope - normalized scope
 * @param model - embedding model name
 * @returns true when a scoped ready embedding row exists
 */
async function hasScopedEmbeddings(
  db: Kysely<DB>,
  scope: NormalizedRetrieveScope,
  model: string,
): Promise<boolean> {
  const row = await db
    .selectFrom("rag_chunk_embeddings",)
    .innerJoin("rag_chunks", "rag_chunks.id", "rag_chunk_embeddings.chunk_id",)
    .innerJoin("rag_documents", "rag_documents.id", "rag_chunks.document_id",)
    .select("rag_chunk_embeddings.chunk_id",)
    .where("rag_chunk_embeddings.model", "=", model,)
    .where("rag_documents.status", "=", "ready",)
    .where(sql<SqlBool>`${buildRetrieveScopeClause(scope, "rag_documents",)}`,)
    .limit(1,)
    .executeTakeFirst();

  return row !== undefined;
}

function finiteNumber(value: number | undefined, fallback: number,): number {
  return value !== undefined && Number.isFinite(value,) ? value : fallback;
}

async function loadChunkRows(db: Kysely<DB>, ids: string[],): Promise<Map<string, ChunkRow>> {
  if (ids.length === 0) { return new Map(); }
  const rows = await db
    .selectFrom("rag_chunks",)
    .innerJoin("rag_documents", "rag_documents.id", "rag_chunks.document_id",)
    .select([
      "rag_chunks.id",
      "rag_chunks.document_id",
      "rag_chunks.chunk_index",
      "rag_chunks.content",
      "rag_chunks.token_estimate",
      "rag_documents.source_kind",
      "rag_documents.source_id",
      "rag_documents.title",
      "rag_documents.source_uri",
    ],)
    .where("rag_chunks.id", "in", ids,)
    .execute();

  return new Map(rows.map((row,) => [row.id, row,] as const),);
}

/**
 * Resolve the default rerank transport (configured rerank role only).
 * Returns null when no rerank model is configured, so `rerank: true` alone
 * never invents an external call.
 */
async function resolveDefaultRerankFn(db: Kysely<DB>,): Promise<RagRerankFn | null> {
  const config = loadConfig();
  const model = await resolveRerankModel(config, db,);
  if (!model) { return null; }
  return (query, documents, options,) =>
    rerankViaLlamaCpp(query, documents, {
      model: options.model ?? model,
      topN: options.topN,
      routing: config.generation.routing,
    },);
}

interface RerankInput {
  rerankFn: RagRerankFn;
  query: string;
  ranked: RankedCandidate[];
  rows: Map<string, ChunkRow>;
  topK: number;
}

async function rerankRanked({ rerankFn, query, ranked, rows, topK, }: RerankInput,): Promise<RankedCandidate[]> {
  const shortlist = ranked.slice(0, Math.max(topK * CANDIDATE_MULTIPLIER, topK,),);
  const documents = shortlist.map((candidate,) => rows.get(candidate.chunkId,)?.content ?? "");

  try {
    const hits = await rerankFn(query, documents, { topN: Math.min(topK, shortlist.length,), },);
    const reordered: RankedCandidate[] = [];
    for (const hit of hits) {
      const candidate = shortlist[hit.index];
      if (!candidate) { continue; }
      reordered.push({ ...candidate, score: hit.score, },);
    }

    return reordered.slice(0, topK,);
  } catch {
    // Fail open to the fused order; retrieval must not break on a rerank outage.
    return ranked;
  }
}

/**
 * Retrieve citation-ready RAG chunks for a query within a scope.
 * @param db - typed Kysely instance
 * @param query - raw user query
 * @param opts - scope, model, fusion, rerank, and budget controls
 * @returns packed chunks ordered by descending relevance
 */
export async function retrieveRagContext(
  db: Kysely<DB>,
  query: string,
  opts: RetrieveOpts = {},
): Promise<RetrievedChunk[]> {
  const startedAt = performance.now();
  const timeoutMs = opts.timeoutMs;
  try {
    if (timeoutMs === undefined || !Number.isFinite(timeoutMs,) || timeoutMs <= 0) {
      const direct = await retrieveRagContextInner(db, query, opts,);
      recordRagRetrieve(performance.now() - startedAt, direct.length,);
      return direct;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject,) => {
        timer = setTimeout(() => reject(new Error(`rag retrieval exceeded time cap of ${timeoutMs}ms`,),), timeoutMs,);
      },);

      const results = await Promise.race([retrieveRagContextInner(db, query, opts,), timeout,],);
      recordRagRetrieve(performance.now() - startedAt, results.length,);
      return results;
    } finally {
      clearTimeout(timer,);
    }
  } catch (err) {
    recordRagRetrieve(performance.now() - startedAt, 0,);
    throw err;
  }
}

async function retrieveRagContextInner(
  db: Kysely<DB>,
  query: string,
  opts: RetrieveOpts = {},
): Promise<RetrievedChunk[]> {
  const text = typeof query === "string" ? query.trim() : "";
  if (text === "") { return []; }

  const scope = normalizeRetrieveScope(opts.scope,);
  if (scope === null) { return []; }

  const topK = positiveInteger(opts.topK, DEFAULT_RAG_TOP_K,);
  const minScore = finiteNumber(opts.minScore, DEFAULT_RAG_MIN_SCORE,);
  const maxTokens = positiveInteger(opts.maxTokens, DEFAULT_RAG_MAX_TOKENS,);
  const candidateLimit = Math.max(topK * CANDIDATE_MULTIPLIER, MIN_CANDIDATE_LIMIT,);
  const model = opts.model?.trim() || resolveEmbedModel();

  let queryVector: Float32Array | null = null;
  if (await hasScopedEmbeddings(db, scope, model,)) {
    const embed = opts.embed ?? embedText;
    try {
      queryVector = await embed(text,);
    } catch {
      // Degrade to lexical-only retrieval when the embedding provider is down.
      queryVector = null;
    }
  }

  const lexical = await searchFtsCandidates(db, scope, text, candidateLimit,);
  const vector: VectorCandidate[] = queryVector === null
    ? []
    : await scanVectorCandidates(db, scope, queryVector, { model, limit: candidateLimit, },);

  if (lexical.length === 0 && vector.length === 0) { return []; }

  let ranked = fuseCandidates(lexical, vector, {
    mode: opts.fusion,
    lexicalWeight: opts.lexicalWeight,
    vectorWeight: opts.vectorWeight,
    topK: candidateLimit,
  },).filter((candidate,) => candidate.score >= minScore);

  if (ranked.length === 0) { return []; }

  const rows = await loadChunkRows(db, ranked.map((candidate,) => candidate.chunkId),);

  if (opts.rerank) {
    const rerankFn = opts.rerankFn ?? (await resolveDefaultRerankFn(db,));
    if (rerankFn) {
      ranked = await rerankRanked({ rerankFn, query: text, ranked, rows, topK, },);
    }
  }

  const maxPerSource = positiveInteger(opts.maxPerSource, topK,);
  const selected = new Set<number>();
  const selectedBySource = new Map<string, number>();
  // Chunks without a source identity each get their own bucket so they never
  // collide with each other or crash diversity grouping.
  const sourceKey = (row: ChunkRow,): string =>
    row.source_kind && row.source_id
      ? `${row.source_kind}\u0000${row.source_id}`
      : `\u0000chunk:${row.id}`;

  let usedTokens = 0;

  const trySelect = (index: number, row: ChunkRow,): void => {
    const key = sourceKey(row,);
    const count = selectedBySource.get(key,) ?? 0;
    if (count >= maxPerSource) { return; }
    const tokens = row.token_estimate > 0 ? row.token_estimate : estimateTokens(row.content,);
    if (usedTokens + tokens > maxTokens) { return; }
    usedTokens += tokens;
    selectedBySource.set(key, count + 1,);
    selected.add(index,);
  };

  // Pass 1: reserve the first-ranked chunk per distinct source up to topK,
  // still inside the shared token budget. A source whose top chunk does not
  // fit is left to pass 2 (its lower-ranked chunks may still fit).
  const reservedSources = new Set<string>();
  for (let index = 0; index < ranked.length && selected.size < topK; index++) {
    const candidate = ranked[index]!;
    const row = rows.get(candidate.chunkId,);
    if (!row) { continue; }
    const key = sourceKey(row,);
    if (reservedSources.has(key,)) { continue; }
    reservedSources.add(key,);
    trySelect(index, row,);
  }

  // Pass 2: fill remaining slots by rank, honouring maxPerSource and budget.
  for (let index = 0; index < ranked.length && selected.size < topK; index++) {
    if (selected.has(index,)) { continue; }
    const candidate = ranked[index]!;
    const row = rows.get(candidate.chunkId,);
    if (!row) { continue; }
    trySelect(index, row,);
  }

  // Emit in rank order so existing descending-relevance ordering is preserved.
  const results: RetrievedChunk[] = [];
  for (let index = 0; index < ranked.length; index++) {
    if (!selected.has(index,)) { continue; }
    const candidate = ranked[index]!;
    const row = rows.get(candidate.chunkId,);
    if (!row) { continue; }

    const chunk: RetrievedChunk = {
      chunkId: row.id,
      documentId: row.document_id,
      sourceKind: row.source_kind,
      sourceId: row.source_id,
      content: row.content,
      score: candidate.score,
      chunkIndex: row.chunk_index,
    };

    if (row.title !== null) { chunk.title = row.title; }
    if (row.source_uri !== null) { chunk.sourceUri = row.source_uri; }
    if (candidate.cosineScore !== undefined) { chunk.cosineScore = candidate.cosineScore; }
    if (candidate.lexicalScore !== undefined) { chunk.lexicalScore = candidate.lexicalScore; }
    results.push(chunk,);
  }

  return results;
}
