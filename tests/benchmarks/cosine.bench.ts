// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Batch cosine top-k benchmark — Rust cdylib vs pure-TS fallback across the
 * RAG vector-scan page shapes (512×384, 4096×768, 20000×1536).
 *
 * Run via `bun run bench cosine`. Each shape compares the default `limit=20`
 * scan call; the 512-row shape is the per-page gate (native ships default-on
 * only at ≥2× there). The `cosine` Cargo feature is default-off, so build with
 * `cargo build --release --features cosine` (same CARGO_TARGET_DIR) to
 * measure the FFI path. Results are printed as JSON + a compact summary.
 */

import { performance, } from "node:perf_hooks";
import { cosineTopK, cosineTopKFallback, getNativeStatus, } from "../../src/native";
import { getNativeModule, } from "../../src/native/loader";

const BENCHMARK_ID = "native-cosine.topk";
const LIMIT = 20;

interface Shape {
  rows: number;
  dims: number;
  warmup: number;
  iterations: number;
}

const SHAPES: Shape[] = [
  { rows: 512, dims: 384, warmup: 10, iterations: 50, },
  { rows: 4096, dims: 768, warmup: 4, iterations: 12, },
  { rows: 20_000, dims: 1536, warmup: 2, iterations: 4, },
];

interface Timing {
  averageMs: number;
  minMs: number;
  p95Ms: number;
}

function makeMatrix(rows: number, dims: number,): { query: Float32Array; matrix: Float32Array } {
  let state = 0x9e37_79b9;
  const next = (): number => {
    state = (Math.imul(state, 1_664_525,) + 1_013_904_223) >>> 0;
    return (state / 0x1_0000_0000) * 2 - 1;
  };
  const query = new Float32Array(dims,);
  for (let i = 0; i < dims; i++) { query[i] = next(); }
  const matrix = new Float32Array(rows * dims,);
  for (let i = 0; i < matrix.length; i++) { matrix[i] = next(); }
  return { query, matrix, };
}

function time(fn: () => unknown, warmup: number, iterations: number,): Timing {
  for (let i = 0; i < warmup; i++) { fn(); }
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const started = performance.now();
    fn();
    samples.push(performance.now() - started,);
  }
  const sorted = [...samples,].sort((a, b,) => a - b);
  const averageMs = samples.reduce((a, b,) => a + b, 0,) / samples.length;
  const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95,),)]!;
  return { averageMs, minMs: sorted[0]!, p95Ms, };
}

const nativeStatus = getNativeStatus();
const nativeCosineAvailable = typeof getNativeModule()?.handle.ll_cosine_topk === "function";
const results: Record<string, unknown> = {
  id: BENCHMARK_ID,
  nativeAvailable: nativeStatus.available,
  nativeCosineAvailable,
};

console.log(
  `[${BENCHMARK_ID}] limit=${LIMIT} nativeAvailable=${nativeStatus.available} cosine=${nativeCosineAvailable}`,
);

for (const shape of SHAPES) {
  const { query, matrix, } = makeMatrix(shape.rows, shape.dims,);
  const opts = { limit: LIMIT, };
  const native = time(() => cosineTopK(query, matrix, opts,), shape.warmup, shape.iterations,);
  const fallback = time(
    () => cosineTopKFallback(query, matrix, opts,),
    shape.warmup,
    shape.iterations,
  );
  const speedup = fallback.averageMs / native.averageMs;
  const key = `${shape.rows}x${shape.dims}`;
  results[key] = { native, fallback, speedup, };
  console.log(
    `${key.padEnd(12,)} native ${native.averageMs.toFixed(4,)} ms  fallback ${fallback.averageMs.toFixed(4,)} ms  p95 ${
      native.p95Ms.toFixed(4,)
    } ms  speedup ${speedup.toFixed(2,)}×`,
  );
}

console.log(JSON.stringify(results, null, 2,),);
if (!nativeCosineAvailable) {
  console.log(
    "NOTE: native ll_cosine_topk unavailable - build with `cargo build --release --features cosine`",
  );
}
