// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Context Window Manager
 *
 * Tracks token usage against configured thresholds and determines when
 * trimming is needed. The former sliding-window computation and inject
 * helpers (PATH B) were removed — the real pipeline is the prompt
 * assembler (`src/assistant/prompt-assembler.ts`) with `ContextCompactor`.
 *
 * This module is stateless — no database operations.
 *
 * Threshold vocabularies (CM-threshold-vocab) — the scales differ on purpose
 * and never compare numerically with each other:
 *   - this file: percentages 0-100 (60/80/95 = warning/critical/imminent),
 *     the player-facing context-status bands;
 *   - `token-counter.ts`: fractions 0-1 (0.70/0.85, danger 0.95) kept as the
 *     FEAT-069 public API contract; it converts to percent only at this
 *     boundary via `toPercent`;
 *   - `context-window-config.ts` / `ContextCompactor`: 0.85 fill fraction,
 *     a compaction trigger (can folding actually shrink the prompt?), not a
 *     status band;
 *   - `chat/pruning/constants.ts`: 0.3 keep / 0.6 promote are cutoffs on a
 *     per-message importance score, a different quantity entirely.
 * Unifying them would conflate display bands, an API contract and two
 * unrelated scoring scales; they stay separate.
 */
import type {
  ContextThreshold,
  ContextThresholds,
} from "./types";

// ─── Default Configuration ────────────────────────────────────

const DEFAULT_THRESHOLDS: ContextThresholds = {
  warning: 60,
  critical: 80,
  imminent: 95,
};

// ─── Threshold State ───────────────────────────────────────────

/**
 * Convert a 0–1 usage fraction to the 0–100 percentage this module's
 * thresholds use. The two vocabularies meet only here: token-counter keeps
 * its public fraction API and converts at the boundary.
 * @param fraction - usage as a fraction of the budget (0–1)
 * @returns usage as a percentage (0–100)
 */
export function toPercent(fraction: number,): number {
  return fraction * 100;
}

/**
 * Get the current context threshold state.
 * @param usagePercentage - Current usage as percentage (0-100)
 * @param thresholds - Threshold configuration
 * @returns Current threshold state
 */
export function getThresholdState(
  usagePercentage: number,
  thresholds: ContextThresholds = DEFAULT_THRESHOLDS,
): ContextThreshold {
  if (usagePercentage >= thresholds.imminent) { return "imminent"; }
  if (usagePercentage >= thresholds.critical) { return "critical"; }
  if (usagePercentage >= thresholds.warning) { return "warning"; }
  return "healthy";
}
