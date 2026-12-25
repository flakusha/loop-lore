// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Deterministic smoke benchmark for memory budget selection.
 * Fixed LCG fixture; no wall-clock-derived input, no thresholds.
 */

import { performance, } from "node:perf_hooks";
import { selectWithinBudget, } from "../../src/memory/budget";

const BENCHMARK_ID = "smoke-chat-memory.select-within-budget";
const ROWS = 300;
const MAX_TOKENS = 512;
const WARMUP = 20;
const ITERATIONS = 100;
const MEMORY_ROUNDS = 5;

interface MemoryRow {
  content: string;
  confidence: number;
  importance: number;
  pinned?: boolean;
}

function seededRows(): MemoryRow[] {
  let state = 0x9E3779B9;
  const rows: MemoryRow[] = [];
  for (let i = 0; i < ROWS; i++) {
    state = (Math.imul(state, 1664525,) + 1013904223) >>> 0;
    const roll = state / 0x1_0000_0000;
    rows.push({
      content: `memory ${i} ${"token ".repeat(4 + (i % 8),)}weight ${roll.toFixed(6,)}`,
      confidence: Number(roll.toFixed(6,),),
      importance: (i * 7) % 101,
      pinned: i % 37 === 0,
    },);
  }
  return rows;
}

function stats(samplesMs: number[],): { medianMs: number; p95Ms: number; minMs: number; maxMs: number } {
  const sorted = [...samplesMs,].sort((a, b,) => a - b);
  const mid = sorted.length / 2;
  return {
    medianMs: (sorted[mid - 1]! + sorted[mid]!) / 2,
    p95Ms: sorted[Math.ceil(sorted.length * 0.95,) - 1]!,
    minMs: sorted[0]!,
    maxMs: sorted[sorted.length - 1]!,
  };
}

const rows = seededRows();
const config = { maxTokens: MAX_TOKENS, };

for (let i = 0; i < WARMUP; i++) {
  selectWithinBudget(rows, config,);
}
const samples: number[] = [];
for (let i = 0; i < ITERATIONS; i++) {
  const start = performance.now();
  selectWithinBudget(rows, config,);
  samples.push(performance.now() - start,);
}

Bun.gc(true,);
const heapBefore = process.memoryUsage().heapUsed;
for (let i = 0; i < MEMORY_ROUNDS; i++) {
  selectWithinBudget(rows, config,);
}
Bun.gc(true,);
const usage = process.memoryUsage();

const result = {
  id: BENCHMARK_ID,
  rows: ROWS,
  maxTokens: MAX_TOKENS,
  selected: selectWithinBudget(rows, config,).length,
  warmup: WARMUP,
  iterations: ITERATIONS,
  ...stats(samples,),
  memory: {
    rounds: MEMORY_ROUNDS,
    heapDeltaBytes: usage.heapUsed - heapBefore,
    rssBytes: usage.rss,
  },
};
console.log(JSON.stringify(result, null, 2,),);
