// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { COSINE_FFI_MIN_ROWS, cosineTopK, cosineTopKFallback, } from "./cosine";
import { getNativeModule, } from "./loader";

function makeRng(seed: number,): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return (state / 0x1_0000_0000) * 2 - 1;
  };
}

function randomMatrix(rows: number, dims: number, seed: number,): {
  query: Float32Array;
  matrix: Float32Array;
} {
  const rng = makeRng(seed,);
  const query = new Float32Array(dims,);
  for (let i = 0; i < dims; i++) { query[i] = rng(); }
  const matrix = new Float32Array(rows * dims,);
  for (let i = 0; i < matrix.length; i++) { matrix[i] = rng(); }
  return { query, matrix, };
}

describe("cosineTopKFallback", () => {
  test("orders hits by score descending with earlier row winning ties", () => {
    const query = new Float32Array([1, 0,],);
    const matrix = new Float32Array([0.2, 5, 0.9, -1, 0.5, 0.5,],);
    const hits = cosineTopKFallback(query, matrix,);
    expect(hits.map((hit,) => hit.index),).toEqual([1, 2, 0,],);
    expect(hits[0]!.score,).toBeCloseTo(0.9, 5,);
    expect(hits[1]!.score,).toBeCloseTo(0.5, 5,);
    expect(hits[2]!.score,).toBeCloseTo(0.2, 5,);

    const tied = new Float32Array([0.5, 0, 0.5, 0, 0.5, 0,],);
    expect(cosineTopKFallback(query, tied,).map((hit,) => hit.index),).toEqual([0, 1, 2,],);
  });

  test("applies minScore floor and limit", () => {
    const query = new Float32Array([1, 0,],);
    const matrix = new Float32Array([0.2, 5, 0.9, -1, 0.5, 0.5,],);
    const floored = cosineTopKFallback(query, matrix, { minScore: 0.5, },);
    expect(floored.map((hit,) => hit.index),).toEqual([1, 2,],);
    expect(cosineTopKFallback(query, matrix, { limit: 1, },).map((hit,) => hit.index),).toEqual([1,],);
    expect(cosineTopKFallback(query, matrix, { minScore: 2, },),).toEqual([],);
  });

  test("handles empty input, zero limit, and dims mismatch", () => {
    const query = new Float32Array([1, 0,],);
    expect(cosineTopKFallback(new Float32Array(0,), new Float32Array(0,),),).toEqual([],);
    expect(cosineTopKFallback(query, new Float32Array(0,),),).toEqual([],);
    expect(cosineTopKFallback(query, new Float32Array([1, 2, 3,],),),).toEqual([],);
    expect(cosineTopKFallback(query, new Float32Array([1, 2,],), { limit: 0, },),).toEqual([],);
    expect(cosineTopKFallback(query, new Float32Array([1, 2,],), { limit: -5, },),).toEqual([],);
  });

  test("rows below the native threshold stay on the TS path", () => {
    const { query, matrix, } = randomMatrix(COSINE_FFI_MIN_ROWS - 1, 8, 7,);
    expect(cosineTopK(query, matrix,),).toEqual(cosineTopKFallback(query, matrix,),);
  });
});

describe("cosineTopK — native vs fallback parity", () => {
  const hasNativeCosine = typeof getNativeModule()?.handle.ll_cosine_topk === "function";
  const parityTest = hasNativeCosine ? test : test.skip;

  parityTest("matches fallback scores within 1e-4 on random matrices", () => {
    for (const [rows, dims,] of [[64, 16,], [100, 32,], [160, 8,],] as const) {
      const { query, matrix, } = randomMatrix(rows, dims, rows + dims,);
      const nativeHits = cosineTopK(query, matrix, { limit: 10, },);
      const fallbackHits = cosineTopKFallback(query, matrix, { limit: 10, },);
      expect(nativeHits,).toHaveLength(fallbackHits.length,);
      for (let i = 0; i < nativeHits.length; i++) {
        expect(nativeHits[i]!.index,).toBe(fallbackHits[i]!.index,);
        expect(nativeHits[i]!.score,).toBeCloseTo(fallbackHits[i]!.score, 4,);
      }
    }
  },);

  parityTest("matches fallback on ties and minScore cuts", () => {
    const query = new Float32Array([1, 0,],);
    const rows = 80;
    const matrix = new Float32Array(rows * 2,);
    for (let row = 0; row < rows; row++) {
      matrix[row * 2] = row % 4 === 0 ? 0.75 : 0.25 + row * 0.001;
    }

    const opts = { minScore: 0.25, limit: 7, };
    const nativeHits = cosineTopK(query, matrix, opts,);
    const fallbackHits = cosineTopKFallback(query, matrix, opts,);
    expect(nativeHits,).toHaveLength(fallbackHits.length,);
    for (let i = 0; i < nativeHits.length; i++) {
      expect(nativeHits[i]!.index,).toBe(fallbackHits[i]!.index,);
      expect(nativeHits[i]!.score,).toBeCloseTo(fallbackHits[i]!.score, 4,);
    }
  },);
});
