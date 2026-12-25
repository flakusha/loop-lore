// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Recorded-baseline gate (B10).
 *
 * `bun run eval:rag` writes a baseline with `--update-baseline` and compares
 * later runs against it. The gate is advisory until MIN_OPERATOR_PAIRS
 * promotable operator seed pairs exist (RD-7/P6), so a synthetic-only
 * baseline can never block a change; cross-project pairs never count
 * (RD-9).
 */
import type { PairCounts, } from "./dataset";
import type { EvalMetrics, EvalReport, } from "./harness";

/** Allowed hit@3 / MRR drop before a run counts as a regression (RQ-4). */
export const GATE_EPSILON = 0.05;
/** Operator pairs required before the gate stops being advisory (RQ-4). */
export const MIN_OPERATOR_PAIRS = 20;

/** Recorded baseline: the stable subset of a report. */
export interface EvalBaseline {
  dataset: string;
  queries: number;
  k: number;
  pairs: PairCounts;
  metrics: EvalMetrics;
}

/** Gate strength: advisory until enough promotable operator pairs exist. */
export type GateMode = "advisory" | "hard";

/** One metric that fell past the epsilon. */
export interface GateRegression {
  metric: "hitAt3" | "mrr";
  baseline: number;
  current: number;
  drop: number;
}

/** Baseline comparison outcome. */
export interface GateComparison {
  mode: GateMode;
  regressions: GateRegression[];
  passed: boolean;
}

/**
 * Reduce a report to the stable baseline record (no latency).
 * @param report - run report
 * @returns baseline record
 */
export function toBaseline(report: EvalReport,): EvalBaseline {
  return {
    dataset: report.dataset,
    queries: report.queries,
    k: report.k,
    pairs: report.pairs,
    metrics: report.metrics,
  };
}

/**
 * Gate strength from provenance counts.
 * @param pairs - origin counts
 * @returns "hard" only once MIN_OPERATOR_PAIRS promotable operator pairs exist
 */
export function gateModeFor(pairs: PairCounts,): GateMode {
  return pairs.promotable >= MIN_OPERATOR_PAIRS ? "hard" : "advisory";
}

/**
 * Compare a report against the recorded baseline with the RQ-4 epsilon.
 * @param report - current run
 * @param baseline - recorded run
 * @param epsilon - allowed hit@3 / MRR drop
 * @returns mode, regressions and pass flag
 */
export function compareToBaseline(
  report: EvalReport,
  baseline: EvalBaseline,
  epsilon = GATE_EPSILON,
): GateComparison {
  const regressions: GateRegression[] = [];
  // Float subtraction makes an exact 0.05 drop read as 0.0500000...4; the
  // tolerance keeps the documented strict boundary (drop > epsilon).
  const tolerance = 1e-9;
  for (const metric of ["hitAt3", "mrr",] as const) {
    const drop = baseline.metrics[metric] - report.metrics[metric];
    if (drop > epsilon + tolerance) {
      regressions.push({ metric, baseline: baseline.metrics[metric], current: report.metrics[metric], drop, },);
    }
  }

  return { mode: gateModeFor(report.pairs,), regressions, passed: regressions.length === 0, };
}

/**
 * Process exit code for a comparison: 1 only when a hard gate regressed.
 * Advisory regressions are reported but never fail the run.
 * @param comparison - baseline comparison
 * @returns 0 or 1
 */
export function gateExitCode(comparison: GateComparison,): number {
  return comparison.mode === "hard" && !comparison.passed ? 1 : 0;
}
