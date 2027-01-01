// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Token Counter — estimates token usage for chat context window monitoring.
 *
 * Delegates the char→token heuristic to the shared estimator
 * (`src/chat/token-utils.ts`) via `defaultTokenCount`.
 */

import { defaultTokenCount, type TokenCountFn, } from "../generation/context-window-config";
import { getThresholdState, toPercent, } from "./context-window";

/** Message shape compatible with chat history */
export interface CountableMessage {
  role: "system" | "user" | "assistant" | "character";
  content: string;
}

/** Threshold percentages for color-coded status */
export const THRESHOLDS = {
  warning: 0.7,
  critical: 0.85,
} as const;

/** Danger band in the same fraction vocabulary as {@link THRESHOLDS}. */
const DANGER = 0.95;

/**
 * Percent view of the fraction thresholds for the shared state machine
 * ({@link getThresholdState} speaks 0–100). Derived, never duplicated, so
 * the two vocabularies cannot drift.
 */
const STATUS_THRESHOLDS = {
  warning: toPercent(THRESHOLDS.warning,),
  critical: toPercent(THRESHOLDS.critical,),
  imminent: toPercent(DANGER,),
};

/** Status levels matching the FEAT-069 spec */
export type ContextStatus = "ok" | "warning" | "critical" | "danger";

/** Result of counting tokens in a message list */
export interface TokenCountResult {
  currentTokens: number;
  maxTokens: number;
  percentage: number;
  status: ContextStatus;
  threshold: number;
}

/**
 * Count total tokens across a list of messages.
 * @param messages - Messages to count
 * @param tokenCountFn
 * @returns Total estimated token count
 */
export function countMessageTokens(
  messages: CountableMessage[],
  tokenCountFn: TokenCountFn = defaultTokenCount,
): number {
  let total = 0;
  for (const msg of messages) { total += tokenCountFn(msg.content,); }
  return total;
}

/**
 * Determine the status level based on percentage of token budget used.
 *
 * | Percentage | Status    | Meaning                              |
 * | ---------- | --------- | ------------------------------------ |
 * | 0–70%      | ok        | Plenty of room                       |
 * | 70–85%     | warning   | Approaching limit                    |
 * | 85–95%     | critical  | Near limit, compaction triggered     |
 * | 95%+       | danger    | Danger, consider pruning/summarizing |
 * @param percentage - Usage percentage (0–1)
 * @returns Status level
 */
export function getStatus(percentage: number,): ContextStatus {
  // Public API speaks fractions (0–1); the shared state machine speaks
  // percent (0–100). Convert once, at the boundary.
  const state = getThresholdState(toPercent(percentage,), STATUS_THRESHOLDS,);
  switch (state) {
    case "imminent":
      return "danger";
    case "critical":
      return "critical";
    case "warning":
      return "warning";
    default:
      return "ok";
  }
}
