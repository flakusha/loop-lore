// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure view-model types and display helpers for the trace inspector.
 */
import { getThrownErrorMessage, } from "../fe-fetch";

export interface ChatTraceMessage {
  id: string;
  role: string;
  contentType: string;
  actorId: string;
  parentId: string | null;
  createdAt: string;
  modelId: string | null;
  provider: string | null;
  status: string;
  generationTimeMs: number | null;
  contentAvailable: boolean;
  contentPreview: string | null;
  contentTruncated: boolean;
  toolCalls: { id: string | null; name: string | null }[];
  toolResult: { toolCallId: string | null; toolName: string | null; toolError: boolean } | null;
  quality: {
    presetName: string | null;
    insertKind: string | null;
    finishReason: string | null;
    repetitionRate: number | null;
  } | null;
}

export interface ChatTraceAttempt {
  id: string;
  parentAttemptId: string | null;
  modelId: string;
  provider: string;
  status: string;
  cancelReason: string | null;
  cancelSource: string | null;
  cancelDetail: string | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
  generationTimeMs: number | null;
  continuationCount: number | null;
  usage: {
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
  };
}

export interface ChatTraceAuxCall {
  id: string;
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

export interface ChatTraceData {
  traceId: string;
  chatId: string;
  targetMessageId: string;
  turnParentMessageId: string | null;
  messages: ChatTraceMessage[];
  messagesTruncated: boolean;
  attempts: ChatTraceAttempt[];
  attemptsTruncated: boolean;
  usage: {
    basis: string;
    cumulative: {
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      attemptsWithUsage: number;
    };
    message: {
      promptTokens: number | null;
      completionTokens: number | null;
      totalTokens: number | null;
    };
  };
  layerTrace: {
    sections: { name: string; chars: number; tokens: number; dropped: boolean }[];
    truncated?: boolean;
    compression?: {
      droppedTokens: number;
      droppedSections: string[];
      compacted: boolean;
      compactedTokens: number;
      overBudgetTokens?: number;
    };
  } | null;
  auxTrail: ChatTraceAuxCall[];
  auxTruncated: boolean;
  correlation: {
    traceId: string;
    attemptIds: string[];
    toolCallIds: string[];
    auxEventIds: string[];
  };
}

export interface ChatTraceViewModel {
  traceId: string;
  modelLabel: string;
  targetStatus: string;
  usageLabel: string;
  latencyLabel: string | null;
  attemptsLabel: string;
  layerLabel: string;
  auxLabel: string;
  truncated: boolean;
}

export interface ChatTraceInspectorState {
  open: boolean;
  loading: boolean;
  error: string | null;
  chatId: string | null;
  messageId: string | null;
  trace: ChatTraceData | null;
  view: ChatTraceViewModel | null;
  openTrace(chatId: string, messageId: string,): Promise<void>;
  refresh(): Promise<void>;
  closeTrace(): void;
  dismissError(): void;
}

function isObject(value: unknown,): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value,);
}

export function unwrapTracePayload(payload: unknown,): ChatTraceData | null {
  if (!isObject(payload,)) { return null; }
  const candidate = isObject(payload["data"],) ? payload["data"] : payload;
  if (
    typeof candidate["traceId"] !== "string" ||
    !Array.isArray(candidate["messages"],) ||
    !Array.isArray(candidate["attempts"],) ||
    !Array.isArray(candidate["auxTrail"],) ||
    !isObject(candidate["usage"],)
  ) {
    return null;
  }

  return candidate as unknown as ChatTraceData;
}

/**
 * Build the small display summary rendered above the raw trace sections.
 * @param trace - loaded trace payload (or null)
 * @returns labels for the inspector header, or null
 */
export function buildTraceViewModel(trace: ChatTraceData | null,): ChatTraceViewModel | null {
  if (!trace) { return null; }
  const target = trace.messages.find((m,) => m.id === trace.targetMessageId) ?? null;
  const lastAttempt = trace.attempts.at(-1,) ?? null;
  const modelId = target?.modelId ?? lastAttempt?.modelId ?? "unknown";
  const provider = target?.provider ?? lastAttempt?.provider ?? "unknown";
  const cumulative = trace.usage.cumulative;
  const messageTotal = trace.usage.message.totalTokens;
  const usageLabel =
    `Prompt ${cumulative.promptTokens} / Completion ${cumulative.completionTokens} / Total ${cumulative.totalTokens} across ${cumulative.attemptsWithUsage} attempt(s)` +
    (messageTotal !== null ? ` · message total ${messageTotal}` : "");

  const latencyMs = target?.generationTimeMs ?? lastAttempt?.generationTimeMs ?? null;
  const layer = trace.layerTrace;
  const layerLabel = layer
    ? `${layer.sections.length} section(s)` +
      (layer.compression
        ? ` · compacted ${
          layer.compression.compacted ? "yes" : "no"
        } · dropped ${layer.compression.droppedTokens} tokens`
        : "")
    : "no layer trace";

  const auxFailures = trace.auxTrail.filter((a,) => !a.success).length;
  const auxLabel = `${trace.auxTrail.length} aux call(s)` + (auxFailures > 0 ? ` · ${auxFailures} failed` : "");
  const truncated = trace.messagesTruncated || trace.attemptsTruncated || trace.auxTruncated;
  return {
    traceId: trace.traceId,
    modelLabel: `${modelId} · ${provider}`,
    targetStatus: target?.status ?? "unknown",
    usageLabel,
    latencyLabel: latencyMs !== null ? `${latencyMs} ms` : null,
    attemptsLabel: `${trace.attempts.length} attempt(s)`,
    layerLabel,
    auxLabel,
    truncated,
  };
}

export function traceErrorMessage(error: unknown,): string {
  const serverMessage = getThrownErrorMessage(error, "",);
  if (serverMessage !== "") { return serverMessage; }
  const message = isObject(error,) && typeof error["message"] === "string" ? error["message"] : "";
  if (message !== "") { return message; }
  return "Failed to load trace";
}
