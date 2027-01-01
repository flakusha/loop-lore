// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * AUX Pipeline — Shared Types
 *
 * Shared contracts for the auxiliary LLM enrichment pipeline.
 * One policy for all AUX tasks: fast, cheap, focused, graceful.
 */
import type { ModelRole, } from "../db/enums-core";

/** Tasks that route through the shared AUX runner. */
export type AuxTaskName =
  | "transition"
  | "intent"
  | "memory"
  | "nsfw"
  | "moderation"
  | "gm-tool"
  | "prompt-improve"
  | "prompt-analysis"
  | "injection-check"
  | "message-action"
  | "chat-title"
  | "rag-ask"
  | "carriage"
  | "adapt"
  | "immersion-audit"
  | "image-prompt"
  | "minimax-prompt"
  | "battle-summary"
  | "context-compaction"
  | "growth-assist";

/** Per-call options for `callAux`. All optional — runner defaults apply. */
export interface AuxCallOptions {
  /** Model role to resolve. Default: "auxiliary". */
  role?: ModelRole;
  /** Per-call timeout in ms. Default: 2000. */
  timeoutMs?: number;
  /** Temperature for deterministic classification. Default: 0.0. */
  temperature?: number;
  /** Max output tokens. Default: 100. */
  maxTokens?: number;
  /** User ID for BYO apiKey resolution (resolveProvider parity). */
  userId?: string;
  /** Chat ID for telemetry context. */
  chatId?: string;
  /**
   * Per-call model pin (provider name). With `provider`/`model` set, the
   * call dispatches exactly that single candidate — no role resolution, no
   * telemetry scoring — still ToS-checked (failure returns null, never
   * throws) and still debited to the caller pool via callWithFailover.
   */
  provider?: string;
  /** Per-call model pin (model id). Pair with `provider`; see above. */
  model?: string;
  /**
   * Explicit task id threaded past the provider boundary (mock/e2e detection).
   * Optional: `callAux` defaults it to its positional `task` argument, so a
   * caller only sets this to assert a different detection identity.
   */
  taskId?: AuxTaskName;
}

/** Result of a successful AUX call. */
export interface AuxCallResult {
  content: string;
  model: string;
  provider: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
}
