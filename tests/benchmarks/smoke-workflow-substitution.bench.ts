// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Deterministic smoke benchmark for workflow substitution and placeholder
 * discovery on a fixed 24-node graph. Explicit variantSeed avoids the
 * Math.random() fallback in resolveVariantSeed.
 */

import { performance, } from "node:perf_hooks";
import { collectPlaceholders, substituteWorkflow, } from "../../src/generation/workflow-substitutor";
import type { SubstitutionVars, } from "../../src/generation/workflow-substitutor";

const BENCHMARK_ID = "smoke-workflow-substitution.graph";
const NODES = 24;
const VARIANT_SEED = 0xC0FFEE;
const WARMUP = 20;
const ITERATIONS = 100;

interface WorkflowNode {
  class_type: string;
  inputs: Record<string, string | number>;
}

function fixedGraph(): { nodes: Record<string, WorkflowNode> } {
  const nodes: Record<string, WorkflowNode> = {};
  for (let i = 0; i < NODES; i++) {
    nodes[`n${i}`] = {
      class_type: i % 6 === 0 ? "CLIPTextEncode" : "KSampler",
      inputs: {
        text: i % 2 === 0 ? "{{prompt}}, {dusk|dawn}" : "{{negative}} {soft|{sharp|hazy}}",
        seed: "{{seed}}",
        steps: "{{steps}}",
        ckpt: "{{ckpt}}",
        width: "{{width}}",
        height: "{{height}}",
      },
    };
  }
  return { nodes, };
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

function time<T,>(fn: () => T,): { value: T; medianMs: number; p95Ms: number; minMs: number; maxMs: number } {
  for (let i = 0; i < WARMUP; i++) {
    fn();
  }
  const samples: number[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const start = performance.now();
    fn();
    samples.push(performance.now() - start,);
  }
  return { value: fn(), ...stats(samples,), };
}

const graph = fixedGraph();
const vars: SubstitutionVars = {
  prompt: "a quiet harbor",
  negative: "blurry, low quality",
  seed: 7,
  steps: 24,
  ckpt: "sdxl",
  width: 1024,
  height: 1024,
};
const options = { expandVariants: true, variantSeed: VARIANT_SEED, };

const substituted = time(() => substituteWorkflow(graph, vars, options,));
const placeholders = time(() => collectPlaceholders(graph,));

const result = {
  id: BENCHMARK_ID,
  nodes: NODES,
  variantSeed: VARIANT_SEED,
  warmup: WARMUP,
  iterations: ITERATIONS,
  placeholders: [...placeholders.value,].sort(),
  substituted: {
    medianMs: substituted.medianMs,
    p95Ms: substituted.p95Ms,
    minMs: substituted.minMs,
    maxMs: substituted.maxMs,
  },
  collect: {
    medianMs: placeholders.medianMs,
    p95Ms: placeholders.p95Ms,
    minMs: placeholders.minMs,
    maxMs: placeholders.maxMs,
  },
};
console.log(JSON.stringify(result, null, 2,),);
