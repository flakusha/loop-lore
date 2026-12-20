// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Recorded-baseline comparison for the RAG eval gate (F7, RQ-4).
 *
 * Rule (DECISIONS Round 6): a hit@3 or MRR drop > 0.05 vs the recorded
 * baseline is a regression. It HARD-fails only when the evaluated set is
 * >= 20 real (P6 operator) pairs; synthetic-only or <20-pair sets are
 * advisory and never fail the run.
 */
import { safeJsonParse, } from "../../utils";
import type { KnownAnswerChunk, } from "./known-answer";
import type { RunSummary, } from "./runner";

/** RQ-4 epsilon: metric drop strictly greater than this is a regression. */
export const RAG_EVAL_EPSILON = 0.05;

/** RQ-4 promotion floor: hard gate only at >= this many real pairs. */
export const RAG_EVAL_HARD_MIN_REAL_PAIRS = 20;

/** Whether a pair set is shipped synthetic fixtures or operator real pairs. */
export type EvalPairKind = "synthetic" | "real";

/** Recorded metrics the current run is compared against. */
export interface RagEvalBaseline {
  version: 1;
  kind: EvalPairKind;
  pairs: number;
  hitAt1: number;
  hitAt3: number;
  mrr: number;
  recallAt5: number;
  recordedAt: string;
}

/** Outcome of comparing a run against the recorded baseline. */
export interface BaselineComparison {
  /** baseline hit@3 − current hit@3 (positive = regression). */
  hitAt3Drop: number;
  /** baseline MRR − current MRR (positive = regression). */
  mrrDrop: number;
  /** True when the evaluated set may hard-fail (>=20 real pairs). */
  hard: boolean;
  /** True only when a >epsilon drop occurs on a hard set. */
  failed: boolean;
  verdict: "pass" | "advisory-drop" | "fail";
}

/**
 * Snapshot a run summary as a recordable baseline.
 * @param summary - aggregated metrics from the eval run
 * @param kind - pair-set kind the run evaluated
 * @param recordedAt - ISO timestamp stamped on the baseline
 * @returns baseline record ready to serialize
 */
export function toBaseline(
  summary: RunSummary,
  kind: EvalPairKind,
  recordedAt: string = new Date().toISOString(),
): RagEvalBaseline {
  return {
    version: 1,
    kind,
    pairs: summary.queries,
    hitAt1: summary.hitAt1,
    hitAt3: summary.hitAt3,
    mrr: summary.mrr,
    recallAt5: summary.recallAt5,
    recordedAt,
  };
}

/**
 * Parse and validate a recorded baseline JSON document.
 * @param text - raw baseline file contents
 * @returns typed baseline
 * @throws {Error} when the JSON or required numeric fields are invalid
 */
export function parseBaseline(text: string,): RagEvalBaseline {
  const parsed = safeJsonParse<RagEvalBaseline>(text,);
  if (!parsed.ok) {
    throw new Error(`invalid baseline JSON (${parsed.error.message})`,);
  }

  const baseline = parsed.value;
  const numerics = [baseline.pairs, baseline.hitAt1, baseline.hitAt3, baseline.mrr, baseline.recallAt5,];
  if (baseline.version !== 1 || numerics.some((value,) => typeof value !== "number" || !Number.isFinite(value,))) {
    throw new Error("baseline is missing required numeric fields",);
  }

  return baseline;
}

/**
 * Compare current metrics against the recorded baseline (RQ-4 rule).
 * @param current - aggregated metrics from this run
 * @param baseline - recorded baseline metrics
 * @param kind - pair-set kind the current run evaluated
 * @returns drops, hard/advisory posture, and verdict
 */
export function compareToBaseline(
  current: RunSummary,
  baseline: RagEvalBaseline,
  kind: EvalPairKind,
): BaselineComparison {
  const hitAt3Drop = baseline.hitAt3 - current.hitAt3;
  const mrrDrop = baseline.mrr - current.mrr;
  const breached = hitAt3Drop > RAG_EVAL_EPSILON + 1e-9 || mrrDrop > RAG_EVAL_EPSILON + 1e-9;
  const hard = kind === "real" && current.queries >= RAG_EVAL_HARD_MIN_REAL_PAIRS;
  const failed = breached && hard;

  return {
    hitAt3Drop,
    mrrDrop,
    hard,
    failed,
    verdict: failed ? "fail" : breached ? "advisory-drop" : "pass",
  };
}

const TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;

function tokenize(text: string,): string[] {
  return text.normalize("NFKC",).toLowerCase().match(TOKEN_PATTERN,) ?? [];
}

/**
 * Deterministic lexical retriever over fixture chunks (no network/LLM).
 * Scores chunks by idf-weighted term frequency, then returns owning
 * document ids in rank order (the shape `runSuite` scores).
 * @param chunks - fixture corpus to retrieve over
 * @returns retriever mapping a query to ranked document ids
 */
export function createLexicalRetriever(
  chunks: KnownAnswerChunk[],
): (query: string,) => Promise<string[]> {
  const indexed = chunks.map((chunk,) => ({
    documentId: chunk.documentId,
    id: chunk.id,
    tokens: tokenize(chunk.text,),
    frequencies: new Map<string, number>(),
  }));

  for (const chunk of indexed) {
    for (const token of chunk.tokens) {
      chunk.frequencies.set(token, (chunk.frequencies.get(token,) ?? 0) + 1,);
    }
  }

  const documentFrequency = new Map<string, number>();
  for (const chunk of indexed) {
    for (const token of chunk.frequencies.keys()) {
      documentFrequency.set(token, (documentFrequency.get(token,) ?? 0) + 1,);
    }
  }

  return async (query: string,): Promise<string[]> => {
    const queryTokens = [...new Set(tokenize(query,),),];
    const scored = indexed.map((chunk,) => {
      let score = 0;
      for (const token of queryTokens) {
        const frequency = chunk.frequencies.get(token,);
        if (frequency === undefined) { continue; }
        const df = documentFrequency.get(token,) ?? 1;
        const idf = Math.log(1 + indexed.length / df,);
        score += idf * (frequency / (frequency + 1));
      }

      return { documentId: chunk.documentId, id: chunk.id, score, };
    },)
      .filter((entry,) => entry.score > 0)
      .sort((a, b,) => (b.score - a.score) || a.id.localeCompare(b.id,));

    const seen = new Set<string>();
    const documentIds: string[] = [];
    for (const entry of scored) {
      if (!seen.has(entry.documentId,)) {
        seen.add(entry.documentId,);
        documentIds.push(entry.documentId,);
      }
    }

    return documentIds;
  };
}
