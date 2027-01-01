// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Cosine native-path gaps — FFI success, missing-symbol fallback, and
 * runtime-error fallback. Isolated-gate only: `mock.module("./loader")` must
 * not serve the fake handle to unrelated suites in shared-process runs.
 */
import { expect, mock, test, } from "bun:test";
import {
  describeOrSkip as describeOrSkipIsolated,
  ISOLATED as ISOLATED_RUN,
} from "../../../../src/test-utils/isolate-only";

type FakeMode = "ok" | "missing" | "error" | "overflow";

const stub = {
  mode: "ok" as FakeMode,
  calls: 0,
  lastArgs: undefined as
    | {
      queryLen: number;
      rows: number;
      dims: number;
      minScore: number;
      outCap: number;
    }
    | undefined,
};

function fakeCosineTopK(
  _query: Float32Array,
  queryLen: number,
  matrix: Float32Array,
  rows: number,
  dims: number,
  minScore: number,
  outIdx: Int32Array,
  outScores: Float32Array,
  outCap: number,
): number {
  stub.calls += 1;
  stub.lastArgs = { queryLen, rows, dims, minScore, outCap, };
  if (stub.mode === "error") { return -1; }
  if (stub.mode === "overflow") { return outCap + 1; }
  const hits: { index: number; score: number }[] = [];
  for (let row = 0; row < rows; row++) {
    let score = 0;
    for (let j = 0; j < dims; j++) {
      score += _query[j]! * matrix[row * dims + j]!;
    }

    if (score >= minScore) { hits.push({ index: row, score, },); }
  }

  hits.sort((a, b,) => b.score - a.score || a.index - b.index);
  const count = Math.min(hits.length, outCap,);
  for (let i = 0; i < count; i++) {
    outIdx[i] = hits[i]!.index;
    outScores[i] = hits[i]!.score;
  }

  return count;
}

if (ISOLATED_RUN) {
  mock.module("./loader", () => ({
    getNativeModule: () =>
      stub.mode === "missing"
        ? { handle: {}, version: (0 << 16) | (5 << 8), }
        : { handle: { ll_cosine_topk: fakeCosineTopK, }, version: (0 << 16) | (5 << 8), },
  }),);
}

const { COSINE_FFI_MIN_ROWS, cosineTopK, cosineTopKFallback, } = await import("./cosine");

function fixture(rows: number,): { query: Float32Array; matrix: Float32Array } {
  const query = new Float32Array([1, 0, 0, 0,],);
  const matrix = new Float32Array(rows * 4,);
  for (let row = 0; row < rows; row++) { matrix[row * 4] = (row % 7) / 7; }
  return { query, matrix, };
}

describeOrSkipIsolated("cosine gaps — native path", () => {
  test("uses the FFI export once at or above the row threshold", () => {
    stub.mode = "ok";
    stub.calls = 0;
    const { query, matrix, } = fixture(COSINE_FFI_MIN_ROWS,);
    const hits = cosineTopK(query, matrix, { minScore: 0.1, limit: 5, },);
    expect(stub.calls,).toBe(1,);
    expect(stub.lastArgs,).toEqual({
      queryLen: 4,
      rows: COSINE_FFI_MIN_ROWS,
      dims: 4,
      minScore: 0.1,
      outCap: 5,
    },);

    expect(hits.length,).toBeLessThanOrEqual(5,);
    expect(hits.map((hit,) => hit.index),).toEqual(
      cosineTopKFallback(query, matrix, { minScore: 0.1, limit: 5, },).map((hit,) => hit.index),
    );
  });

  test("stays on the TS path below the row threshold", () => {
    stub.mode = "ok";
    stub.calls = 0;
    const { query, matrix, } = fixture(COSINE_FFI_MIN_ROWS - 1,);
    const hits = cosineTopK(query, matrix, { limit: 5, },);
    expect(stub.calls,).toBe(0,);
    expect(hits,).toEqual(cosineTopKFallback(query, matrix, { limit: 5, },),);
  });
},);

describeOrSkipIsolated("cosine gaps — fallback paths", () => {
  test("missing symbol falls back to TS without throwing", () => {
    stub.mode = "missing";
    stub.calls = 0;
    const { query, matrix, } = fixture(COSINE_FFI_MIN_ROWS,);
    const hits = cosineTopK(query, matrix, { limit: 5, },);
    expect(stub.calls,).toBe(0,);
    expect(hits,).toEqual(cosineTopKFallback(query, matrix, { limit: 5, },),);
  });

  test("runtime -1 falls back to TS", () => {
    stub.mode = "error";
    stub.calls = 0;
    const { query, matrix, } = fixture(COSINE_FFI_MIN_ROWS,);
    const hits = cosineTopK(query, matrix, { limit: 5, },);
    expect(stub.calls,).toBe(1,);
    expect(hits,).toEqual(cosineTopKFallback(query, matrix, { limit: 5, },),);
  });

  test("out-of-range hit count falls back to TS", () => {
    stub.mode = "overflow";
    stub.calls = 0;
    const { query, matrix, } = fixture(COSINE_FFI_MIN_ROWS,);
    const hits = cosineTopK(query, matrix, { limit: 5, },);
    expect(stub.calls,).toBe(1,);
    expect(hits,).toEqual(cosineTopKFallback(query, matrix, { limit: 5, },),);
  });
},);
