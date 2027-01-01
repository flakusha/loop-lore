// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Lore section logger — the structured-logging surface for lore prompt
 * assembly.
 *
 * The repo has no lore-specific telemetry (no `lore` counters under
 * `src/telemetry/`; the Prometheus counters are product-prefixed and cannot
 * attribute a skip to a group), so the group admission pass logs its
 * admits/skips through the structured logger instead.
 */
import { getChildLogger, } from "../../../logger";
import type { Logger, } from "../../../logger";
import type { LoreScanTraceEntry, } from "../types";
import type { InclusionGroupDecision, } from "./lore-activation";

/** Child logger for the lore section; null when no root logger is initialized. */
export function loreLogger(): Logger | null {
  return getChildLogger("assistant/prompt/lore",);
}

/**
 * Log the inclusion-group admission decisions — the group that fired and the
 * group members it excluded.
 * @param decisions
 * @returns void
 */
export function logGroupAdmissions(decisions: readonly InclusionGroupDecision[],): void {
  const log = loreLogger();
  if (!log) { return; }
  for (const decision of decisions) {
    log.debug("lore inclusion group admission", {
      group: decision.group,
      winner_id: decision.winner_id,
      skipped_ids: decision.skipped_ids,
    },);
  }
}

/** Reasons that count as fired in the scan-trace summary. */
const FIRED_REASONS = new Set(["admitted", "matched", "no-keys",],);

/**
 * Log one lore scan-trace summary line: rows scanned, rows fired, and skip
 * counts keyed by the gate that stopped each remaining row (Pyre §2.2).
 * @param trace Final per-row gate outcomes from one lore section build.
 * @returns void
 */
export interface LoreScanTraceSummaryOptions {
  /** Filterable rows admitted without FTS narrowing (Stage A limiter bypass). */
  prefilterBypass?: number;
}

export function logLoreScanTrace(
  trace: readonly LoreScanTraceEntry[],
  opts?: LoreScanTraceSummaryOptions,
): void {
  const log = loreLogger();
  if (!log || trace.length === 0) { return; }
  let fired = 0;
  const skipped: Record<string, number> = {};
  for (const entry of trace) {
    if (FIRED_REASONS.has(entry.reason,)) { fired++; }
    else { skipped[entry.reason] = (skipped[entry.reason] ?? 0) + 1; }
  }

  log.debug("lore scan trace", {
    scanned: trace.length,
    fired,
    skipped,
    prefilterBypass: opts?.prefilterBypass ?? 0,
  },);
}
