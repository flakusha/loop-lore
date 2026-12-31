// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GenerateRequest — HTTP request shape for POST /api/generation/generate.
 *
 * Extracted from generate-route.ts into its own module to break the type-only
 * circular import between the handleGenerate orchestrator and its pipeline
 * step modules (build-prompt / stream-to-client / non-stream).
 */

import type { RegenStyle, } from "../smart-regen";
import type { GenerationMessage, GenerationOptions, } from "../types";

/** */
export interface GenerateRequest {
  /** Chat to generate for */
  chatId: string;
  /** Parent message ID (user message being responded to) */
  parentMessageId: string;
  /** Actor generating the response */
  actorId: string;
  /** Model override (uses config default if absent) */
  modelId?: string;
  /** Provider override (uses config default if absent) */
  provider?: string;
  /** Explicit prompt messages (uses prompt assembler if absent) */
  prompt?: GenerationMessage[];
  /** Inject actor `mes_example` few-shot pairs into the prompt (default: true for chat-reply). */
  includeExamples?: boolean;
  /** Scope prompt history/memories/game state to the active branch chain (XG-36). */
  spoilerFree?: boolean;
  /** System prompt override */
  systemPrompt?: string;
  /** Generation params */
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  /** Stream response (default: false) */
  stream?: boolean;
  /** Idempotency key for dedup */
  idempotencyKey: string;
  /**
   * Fill this existing pending row with the result instead of inserting a new
   * message (smart-regen variant path; implies non-streaming delivery).
   */
  targetMessageId?: string;
  /**
   * Validated smart-regen style — its instruction is appended to the system
   * message of the LLM payload (unknown values are ignored).
   */
  regenStyle?: RegenStyle;
  /**
   * Chat-format key — looked up in `templates.llm.chatFormats`. When set the
   * LLM payload messages are wrapped per the matching template before being
   * sent to the provider.
   */
  format?: string;
  /** Repetition detection config */
  repetitionDetection: GenerationOptions["repetitionDetection"];
  /** Policy detection config */
  policyDetection: GenerationOptions["policyDetection"];
  /** Response limit config */
  responseLimit: GenerationOptions["responseLimit"];
  /** Continuation metadata */
  parentAttemptId?: string;
  continuationNumber?: number;
  partialContent?: string;
  stepIndex?: number;
  totalSteps?: number;
  /** llama.cpp extended params (passthrough) */
  minP?: number;
  topK?: number;
  typicalP?: number;
  repeatPenalty?: number;
  dryMultiplier?: number;
  dryBase?: number;
  dryAllowedLength?: number;
  xtcProbability?: number;
  dynatempRange?: number;
  dynatempExponent?: number;
  reasoningBudget?: number;
  /** llama.cpp thinking-level knob (per-request `reasoning_effort`) */
  reasoningEffort?: string;
  /** llama-server chat-template kwargs passthrough (`chat_template_kwargs`) */
  chatTemplateKwargs?: Record<string, unknown>;
  /** llama-server thinking-tag extraction (`reasoning_format`, e.g. `deepseek`) */
  reasoningFormat?: string;
  presencePenalty?: number;
  frequencyPenalty?: number;
  /** Reuse cached prompt prefix (llama-server `cache_prompt`) */
  cachePrompt?: boolean;
  /** GBNF grammar for constrained generation (llama-server `grammar`) */
  grammar?: string;
  /** Structured-output schema (llama-server `response_format`) */
  responseFormat?: Record<string, unknown>;
  stop?: string[];
  /** Provisioned resource to dispatch through (quota-guarded facade path). */
  resourceId?: string;
}
