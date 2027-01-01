// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Batch cosine top-k — native-first, pure-TS fallback.
 *
 * Scores a query vector against a flat row-major f32 matrix. Uses the Rust
 * cdylib (`ll_cosine_topk` via `loader.ts`) once the matrix is large enough
 * for FFI to pay off, otherwise a pure-TS dot loop with identical semantics:
 * rows below `minScore` (or NaN) are skipped, hits are ordered by score
 * descending with earlier row index winning ties. No allocation crosses the
 * FFI boundary — the caller allocates the output buffers.
 * @module native-cosine
 */

import { getNativeModule, } from "./loader";

/**
 * Minimum row count before the native batch path is used. Below this the
 * FFI + buffer-marshaling cost exceeds a short JS dot loop.
 */
export const COSINE_FFI_MIN_ROWS = 64;

/** One scored row from {@link cosineTopK}. */
export interface CosineHit {
  /** Row index into the flat matrix. */
  index: number;
  /** Dot-product score. */
  score: number;
}

/** Options for {@link cosineTopK}. */
export interface CosineTopKOptions {
  /** Cosine floor applied per row (default: no floor). */
  minScore?: number;
  /** Max hits returned (default: all rows). */
  limit?: number;
}

function resolveLimit(rawLimit: number | undefined, rows: number,): number {
  if (rawLimit === undefined || !Number.isFinite(rawLimit,)) { return rows; }
  return Math.max(0, Math.floor(rawLimit,),);
}

/**
 * Pure-TS batch cosine top-k — fallback with identical semantics to the
 * native export. Rows are scored by f64 accumulation of the f32 products.
 * @param query - query vector (`query.length` = dims)
 * @param matrix - flat row-major matrix, `matrix.length = rows * dims`
 * @param options - score floor and result limit
 * @returns scored hits ordered by descending score, earlier row first
 */
export function cosineTopKFallback(
  query: Float32Array,
  matrix: Float32Array,
  options: CosineTopKOptions = {},
): CosineHit[] {
  const dims = query.length;
  if (dims === 0 || matrix.length === 0 || matrix.length % dims !== 0) { return []; }
  const rows = matrix.length / dims;
  const limit = resolveLimit(options.limit, rows,);
  if (limit === 0) { return []; }
  const minScore = options.minScore ?? Number.NEGATIVE_INFINITY;
  const hits: CosineHit[] = [];
  for (let row = 0; row < rows; row++) {
    const base = row * dims;
    let score = 0;
    for (let j = 0; j < dims; j++) { score += query[j]! * matrix[base + j]!; }
    if (score >= minScore) { hits.push({ index: row, score, },); }
  }

  hits.sort((a, b,) => b.score - a.score || a.index - b.index);
  return hits.length > limit ? hits.slice(0, limit,) : hits;
}

/**
 * Batch cosine top-k — native when the cdylib exposes `ll_cosine_topk` and
 * the matrix has at least {@link COSINE_FFI_MIN_ROWS} rows, else pure TS.
 * @param query - query vector (`query.length` = dims)
 * @param matrix - flat row-major matrix, `matrix.length = rows * dims`
 * @param options - score floor and result limit
 * @returns scored hits ordered by descending score, earlier row first
 */
export function cosineTopK(
  query: Float32Array,
  matrix: Float32Array,
  options: CosineTopKOptions = {},
): CosineHit[] {
  const dims = query.length;
  if (dims === 0 || matrix.length === 0 || matrix.length % dims !== 0) { return []; }
  const rows = matrix.length / dims;
  const limit = resolveLimit(options.limit, rows,);
  if (limit === 0) { return []; }
  const minScore = options.minScore ?? Number.NEGATIVE_INFINITY;

  const native = getNativeModule();
  if (
    native !== null && rows >= COSINE_FFI_MIN_ROWS &&
    typeof native.handle.ll_cosine_topk === "function"
  ) {
    const cap = Math.min(rows, limit,);
    const outIdx = new Int32Array(cap,);
    const outScores = new Float32Array(cap,);
    const count = native.handle.ll_cosine_topk(
      query,
      dims,
      matrix,
      rows,
      dims,
      minScore,
      outIdx,
      outScores,
      cap,
    );

    if (count >= 0 && count <= cap) {
      const hits: CosineHit[] = [];
      for (let i = 0; i < count; i++) {
        hits.push({ index: outIdx[i]!, score: outScores[i]!, },);
      }

      return hits;
    }
    // ABI contract violation at runtime — never trust the binary; degrade.
  }

  return cosineTopKFallback(query, matrix, { minScore, limit, },);
}
