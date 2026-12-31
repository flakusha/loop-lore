// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared types, bounds, and row shapes for prompt/turn trace reconstruction.
 */
import type { Selectable, } from "kysely";
import type { GenerationAttempts, Messages, TelemetryEvents, } from "../db/schema";
import type { PersistedLayerTrace, } from "./quality/metadata";

export const MAX_TRACE_MESSAGES = 24;
export const MAX_TRACE_TOOL_RESULTS = 12;
export const MAX_TRACE_ATTEMPTS = 20;
export const MAX_TRACE_AUX = 20;
export const MAX_TRACE_SECTIONS = 64;
export const MAX_TRACE_CONTENT_CHARS = 400;
export const MAX_TOOL_CALLS = 8;
export const MAX_TEXT_FIELD_CHARS = 120;
export const MAX_ERROR_CHARS = 300;
export const AUX_WINDOW_PAD_MS = 60_000;

export interface TraceUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export interface TraceAttempt {
  id: string;
  parentAttemptId: string | null;
  actorId: string;
  modelId: string;
  provider: string;
  status: Selectable<GenerationAttempts>["status"];
  cancelReason: Selectable<GenerationAttempts>["cancel_reason"];
  cancelSource: Selectable<GenerationAttempts>["cancel_source"];
  cancelDetail: string | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
  generationTimeMs: number | null;
  streamingChunksReceived: number | null;
  streamingCharsReceived: number | null;
  repetitionScore: number | null;
  stepIndex: number | null;
  totalSteps: number | null;
  continuationCount: number | null;
  responseCountInTurn: number | null;
  deliveryConfirmedAt: string | null;
  usage: TraceUsage;
}

export interface TraceToolCall {
  id: string | null;
  name: string | null;
}

export interface TraceToolResult {
  toolCallId: string | null;
  toolName: string | null;
  toolError: boolean;
}

export interface TraceMessage {
  id: string;
  role: Selectable<Messages>["role"];
  contentType: Selectable<Messages>["content_type"];
  actorId: string;
  parentId: string | null;
  createdAt: string;
  modelId: string | null;
  provider: string | null;
  status: Selectable<Messages>["status"];
  tokenCounts: {
    prompt: number | null;
    completion: number | null;
    total: number | null;
  };
  generationTimeMs: number | null;
  tokensPerSecond: number | null;
  contentAvailable: boolean;
  contentPreview: string | null;
  contentTruncated: boolean;
  toolCalls: TraceToolCall[];
  toolResult: TraceToolResult | null;
  quality: {
    presetName: string | null;
    insertKind: string | null;
    finishReason: string | null;
    repetitionRate: number | null;
  } | null;
}

export interface TraceAuxCall {
  id: string;
  eventType: "aux.call";
  task: string;
  role: string | null;
  model: string | null;
  provider: string | null;
  latencyMs: number;
  success: boolean;
  promptTokens: number;
  completionTokens: number;
  transport: string | null;
  errorCategory: string | null;
  createdAt: string;
}

export interface ChatTracePayload {
  traceId: string;
  chatId: string;
  targetMessageId: string;
  turnParentMessageId: string | null;
  messages: TraceMessage[];
  messagesTruncated: boolean;
  attempts: TraceAttempt[];
  attemptsTruncated: boolean;
  usage: {
    basis: "attempts";
    perCall: (TraceUsage & { attemptId: string })[];
    cumulative: TraceUsage & { attemptsWithUsage: number };
    message: {
      promptTokens: number | null;
      completionTokens: number | null;
      totalTokens: number | null;
    };
  };
  layerTrace: PersistedLayerTrace | null;
  auxTrail: TraceAuxCall[];
  auxTruncated: boolean;
  correlation: {
    traceId: string;
    chatId: string;
    targetMessageId: string;
    turnParentMessageId: string | null;
    attemptIds: string[];
    toolCallIds: string[];
    auxEventIds: string[];
    auxScope: {
      chatIdHash: string | null;
      windowStart: string;
      windowEnd: string;
    };
  };
}

export const MESSAGE_COLUMNS = [
  "id",
  "chat_id",
  "actor_id",
  "parent_id",
  "role",
  "content",
  "key_id",
  "content_plaintext",
  "content_type",
  "status",
  "model_id",
  "provider",
  "token_count_prompt",
  "token_count_completion",
  "token_count_total",
  "generation_time_ms",
  "tokens_per_second",
  "created_at",
  "metadata",
  "tool_calls",
] as const;

export type TraceMessageRow = Pick<Selectable<Messages>, (typeof MESSAGE_COLUMNS)[number]>;
export type TraceAttemptRow = Selectable<GenerationAttempts>;
export type AuxEventRow = Pick<Selectable<TelemetryEvents>, "id" | "event_data" | "created_at">;
