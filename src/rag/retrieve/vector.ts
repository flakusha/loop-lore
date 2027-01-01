// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Exact cosine vector retrieval over scoped RAG chunk embeddings.
 *
 * There is no ANN index in v1: embeddings are scanned in chunk-id batches and
 * ranked by dot product. Stored vectors are unit-normalized by ingest (and the
 * query is normalized here), so dot product is cosine similarity.
 */
import { cosineTopK, } from "@loop-lore/core/native/cosine";
import { type Kysely, sql, type SqlBool, } from "kysely";
import type { DB, } from "../../db";
import { safeFromUint8Array, } from "../../utils/safe-buffer";
import {
  buildRetrieveScopeClause,
  compareChunkId,
  type NormalizedRetrieveScope,
  type VectorCandidate,
} from "./types";

/** Rows decoded per keyset page during a vector scan. */
export const DEFAULT_VECTOR_SCAN_BATCH = 512;

/**
 * Default ceiling on rows scored per vector scan.
 *
 * ponytail: exact scan capped at 20k rows (chunk-id order is hash-derived,
 * so the window is an arbitrary-but-stable subset); raise the cap or add an
 * ANN index when corpora outgrow it.
 */
export const DEFAULT_VECTOR_MAX_SCAN_ROWS = 20_000;

/**
 * Decode a stored Float32 embedding BLOB.
 * @param blob - raw SQLite BLOB
 * @param dimensions - stored dimension count (truncates to the byte length)
 * @throws {Error} when the blob cannot be adopted by the safe buffer guard
 * @returns float view over the blob bytes
 */
export function decodeEmbeddingBlob(blob: Uint8Array, dimensions?: number,): Float32Array {
  const sized = safeFromUint8Array(new Uint8Array(blob,),);
  if (!sized.ok) { throw sized.error; }
  const buf = sized.buffer;
  const available = Math.floor(buf.byteLength / 4,);
  const dims = dimensions !== undefined && dimensions > 0
    ? Math.min(dimensions, available,)
    : available;

  return new Float32Array(buf.buffer, buf.byteOffset, dims,);
}

/**
 * Unit-normalize a vector. Returns an empty vector for zero magnitude.
 * @param vector
 * @returns normalized copy (the input when already unit length)
 */
export function normalizeVector(vector: Float32Array,): Float32Array {
  let norm = 0;
  for (let i = 0; i < vector.length; i++) {
    const value = vector[i]!;
    norm += value * value;
  }

  if (norm === 0) { return new Float32Array(0,); }
  if (Math.abs(norm - 1,) < 1e-6) { return vector; }
  const magnitude = Math.sqrt(norm,);
  const out = new Float32Array(vector.length,);
  for (let i = 0; i < vector.length; i++) { out[i] = vector[i]! / magnitude; }
  return out;
}

/** Options for {@link scanVectorCandidates}. */
export interface VectorScanOptions {
  /** Embedding model to compare against; rows from other models are skipped. */
  model?: string;
  /** Max candidates returned. */
  limit?: number;
  /** Cosine floor applied per candidate (default: no floor). */
  minScore?: number;
  /** Rows per keyset page. */
  batchSize?: number;
  /** Hard cap on rows scored per call (default {@link DEFAULT_VECTOR_MAX_SCAN_ROWS}). */
  maxScanRows?: number;
}

/**
 * Score scoped chunk embeddings against a query vector.
 *
 * Only `ready` documents in the normalized scope are considered, and only
 * embeddings with the same model and dimension as the query are compared -
 * cosine across different embedding spaces is meaningless.
 * @param db - typed Kysely instance
 * @param scope - normalized scope (already default-deny checked)
 * @param queryVector - query embedding
 * @param options - model/limit/floor/batch controls
 * @returns candidates ordered by descending cosine, chunk id as tie break
 */
export async function scanVectorCandidates(
  db: Kysely<DB>,
  scope: NormalizedRetrieveScope,
  queryVector: Float32Array,
  options: VectorScanOptions = {},
): Promise<VectorCandidate[]> {
  const query = normalizeVector(queryVector,);
  if (query.length === 0) { return []; }

  const limit = Math.max(0, Math.floor(options.limit ?? 20,),);
  if (limit === 0) { return []; }
  const maxScanRows = Math.floor(options.maxScanRows ?? DEFAULT_VECTOR_MAX_SCAN_ROWS,);
  if (!(maxScanRows > 0)) { return []; }
  const minScore = options.minScore ?? Number.NEGATIVE_INFINITY;
  const batchSize = Math.max(1, Math.floor(options.batchSize ?? DEFAULT_VECTOR_SCAN_BATCH,),);
  const model = options.model?.trim();

  const scored: VectorCandidate[] = [];
  let lastId: string | null = null;
  let scanned = 0;

  for (;;) {
    const pageSize = Math.min(batchSize, maxScanRows - scanned,);
    if (pageSize <= 0) { break; }
    const rows = await db
      .selectFrom("rag_chunk_embeddings",)
      .innerJoin("rag_chunks", "rag_chunks.id", "rag_chunk_embeddings.chunk_id",)
      .innerJoin("rag_documents", "rag_documents.id", "rag_chunks.document_id",)
      .select([
        "rag_chunk_embeddings.chunk_id",
        "rag_chunk_embeddings.vector_blob",
        "rag_chunk_embeddings.dimensions",
      ],)
      .where("rag_documents.status", "=", "ready",)
      .where("rag_chunk_embeddings.dimensions", "=", query.length,)
      .where(sql<SqlBool>`${buildRetrieveScopeClause(scope, "rag_documents",)}`,)
      .where((eb,) => model ? eb("rag_chunk_embeddings.model", "=", model,) : eb.val(true,))
      .where((eb,) => lastId === null ? eb.val(true,) : eb("rag_chunk_embeddings.chunk_id", ">", lastId,))
      .orderBy("rag_chunk_embeddings.chunk_id",)
      .limit(pageSize,)
      .execute();

    if (rows.length === 0) { break; }
    scanned += rows.length;

    // Pack decoded row views into one flat row-major matrix per page so the
    // native cosine export scores the whole page in a single FFI call.
    const dims = query.length;
    const matrix = new Float32Array(rows.length * dims,);
    const chunkIds: string[] = [];
    let packed = 0;
    for (const row of rows) {
      const vector = decodeEmbeddingBlob(row.vector_blob, row.dimensions,);
      if (vector.length !== dims) { continue; }
      matrix.set(vector, packed * dims,);
      chunkIds.push(row.chunk_id,);
      packed++;
    }

    if (packed > 0) {
      const flat = packed === rows.length ? matrix : matrix.subarray(0, packed * dims,);
      const hits = cosineTopK(query, flat, { minScore, limit, },);
      for (const hit of hits) {
        scored.push({ chunkId: chunkIds[hit.index]!, score: hit.score, },);
      }
    }

    // Bound the candidate set before the next page: keep only the current
    // top `limit`, so memory stays O(limit + batchSize) however wide the
    // scan window is.
    if (scored.length > limit) {
      scored.sort((a, b,) => b.score - a.score || compareChunkId(a.chunkId, b.chunkId,));
      scored.length = limit;
    }

    lastId = rows[rows.length - 1]!.chunk_id;
    if (rows.length < pageSize) { break; }
  }

  scored.sort((a, b,) => b.score - a.score || compareChunkId(a.chunkId, b.chunkId,));
  return scored.slice(0, limit,);
}
