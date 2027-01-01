// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounded in-memory counters for harness routing skip reasons.
 *
 * Admin diagnostics only: fixed enum, no prompt/content/secrets, reset on
 * restart. Incremented at real ProfileSelector admission skip points; no
 * routing behavior change.
 */

/** Fixed skip reasons surfaced by harness profile admission. */
export const HARNESS_SKIP_REASONS = [
  "tos_unacknowledged",
  "model_not_allowed",
  "quota",
  "breaker",
  "capability",
  "health",
] as const;

/** One harness admission skip reason. */
export type HarnessSkipReason = (typeof HARNESS_SKIP_REASONS)[number];

/** Counter snapshot keyed by skip reason. */
export type HarnessSkipReasonCounts = Record<HarnessSkipReason, number>;

/** Zeroed counter map. */
function emptyCounts(): HarnessSkipReasonCounts {
  return {
    tos_unacknowledged: 0,
    model_not_allowed: 0,
    quota: 0,
    breaker: 0,
    capability: 0,
    health: 0,
  };
}

let counts: HarnessSkipReasonCounts = emptyCounts();

/**
 * Increment one skip-reason counter.
 * @param reason - fixed skip reason
 */
export function recordHarnessSkipReason(reason: HarnessSkipReason,): void {
  counts[reason] += 1;
}

/**
 * Read a snapshot of skip-reason counters.
 * @returns counter values by reason
 */
export function getHarnessSkipReasonCounts(): HarnessSkipReasonCounts {
  return { ...counts, };
}

/** Reset all skip-reason counters. Test seam / process restart equivalent. */
export function resetHarnessSkipReasonCounters(): void {
  counts = emptyCounts();
}
