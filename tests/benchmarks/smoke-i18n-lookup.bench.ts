// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Deterministic smoke benchmark for translator lookup. The injected pluralRule
 * keeps Intl.PluralRules construction and selection out of the measurement.
 */

import { performance, } from "node:perf_hooks";
import { createTranslator, flattenTranslations, } from "../../packages/i18n/src/translator";
import type { TranslationMap, } from "../../packages/i18n/src/types";

const BENCHMARK_ID = "smoke-i18n-lookup.translator";
const WARMUP = 20;
const ITERATIONS = 100;

const CATALOG: TranslationMap = {
  chat: {
    send: "Send",
    retry: "Retry",
    empty: "Nothing to send yet",
    status: "{name} is {state}",
    count: { one: "{count} message", other: "{count} messages", },
  },
  world: {
    create: "Create world",
    edit: "Edit world",
    delete: "Delete world",
    count: { one: "{count} world", other: "{count} worlds", },
  },
  memory: {
    save: "Save memory",
    prune: "Prune memories",
    count: { one: "{count} memory", other: "{count} memories", },
  },
  settings: {
    theme: "Theme",
    language: "Language",
    save: "Saved",
  },
};
const FALLBACK: TranslationMap = { chat: { send: "Send", }, };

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

const primary = flattenTranslations(CATALOG,);
const keys = [...primary.keys(),].sort();
const translate = createTranslator({
  primary,
  fallback: flattenTranslations(FALLBACK,),
  locale: "en",
  pluralRule: () => "other",
},);
const params = { count: 2, name: "traveler", state: "waiting", };

for (let i = 0; i < WARMUP; i++) {
  for (const key of keys) {
    translate(key, params,);
  }
}
const samples: number[] = [];
for (let i = 0; i < ITERATIONS; i++) {
  const start = performance.now();
  for (const key of keys) {
    translate(key, params,);
  }
  samples.push(performance.now() - start,);
}

const result = {
  id: BENCHMARK_ID,
  catalogKeys: keys.length,
  lookupsPerCall: keys.length,
  warmup: WARMUP,
  iterations: ITERATIONS,
  ...stats(samples,),
};
console.log(JSON.stringify(result, null, 2,),);
