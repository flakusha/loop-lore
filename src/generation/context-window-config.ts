// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Context Window Configuration
 *
 * Standalone types for context compression, token budget
 * enforcement, and LLM-based summarization/extraction callbacks.
 * Only import is the shared token estimator (no generation-module deps).
 */

import { estimateTokens, } from "../chat/token-utils";

// ── Message shape (compatible with GenerationMessage) ───────

/** */
export interface ContextMessage {
  role: "system" | "user" | "assistant" | "character";
  content: string;
  name?: string;
}

// ── Config ──────────────────────────────────────────────────

/** */
export interface ContextWindowConfig {
  /** Context window size in tokens (default: 32000) */
  maxContextTokens: number;
  /** Minimum recent messages to preserve verbatim (default: 8) */
  minRecentMessages: number;
  /** Compression strategy */
  strategy: "sliding" | "summarize" | "truncate";
  /** Threshold to trigger compression (% of maxContextTokens, default: 0.75) */
  compressionThreshold: number;
  /** Minimum turns (user+assistant pairs) to keep after compression (default: 1) */
  minTurnsAfterCompression: number;
}

// ── Callbacks (opt-in, caller wires the LLM) ────────────────

/** Count tokens in a string. Default: character-based estimate (~4 chars/token) */
export type TokenCountFn = (text: string,) => number;

/** LLM-based summarization: caller injects to avoid circular import */
export type SummarizeFn = (messages: string[],) => Promise<string>;

/** LLM-based fact extraction: caller injects to avoid circular import */
export type ExtractFn = (messagePair: {
  user: string;
  assistant: string;
},) => Promise<{ content: string; confidence: number; importance: number; keywords: string[] }[]>;

// ── Defaults ────────────────────────────────────────────────

export const DEFAULT_CONTEXT_WINDOW: ContextWindowConfig = {
  maxContextTokens: 32_000,
  minRecentMessages: 8,
  strategy: "sliding",
  compressionThreshold: 0.75,
  minTurnsAfterCompression: 1,
};

/**
 * Whether a candidate context budget is usable. `null`/`undefined` mean
 * "unset"; non-positive values are treated the same so a 0 column or a 0
 * registry row can never zero the budget.
 * @param value - candidate budget
 * @returns true for a positive finite number
 */
export function isUsableContextBudget(value: number | null | undefined,): value is number {
  return typeof value === "number" && value > 0;
}

/**
 * Resolve the effective context budget. One precedence for every caller
 * (generation and the budget advisor) so the displayed budget cannot drift
 * from the one generation uses: explicit per-request override > chat's
 * `context_max_tokens` setting > model capability registry > 32K default.
 * @param sources - candidate budgets, each optional
 * @returns the first usable candidate, else the default context window
 */
export function resolveContextBudget(sources: {
  explicit?: number | null;
  chatMaxTokens?: number | null;
  registryMaxTokens?: number | null;
},): number {
  if (isUsableContextBudget(sources.explicit,)) { return sources.explicit; }
  if (isUsableContextBudget(sources.chatMaxTokens,)) { return sources.chatMaxTokens; }
  if (isUsableContextBudget(sources.registryMaxTokens,)) { return sources.registryMaxTokens; }
  return DEFAULT_CONTEXT_WINDOW.maxContextTokens;
}

/**
 * Rough token estimate, delegated to the shared heuristic
 * (`src/chat/token-utils.ts` — ~4 characters per token, English-optimized).
 * @param text
 * @returns {number}
 */
export function defaultTokenCount(text: string,): number {
  return estimateTokens(text,);
}
