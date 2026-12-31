// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure projections from persisted rows into the bounded trace payload shapes.
 */
import { isRecord, jsonParseOr, } from "../utils";
import type { PersistedLayerTrace, PersistedSectionTrace, } from "./quality/metadata";
import { finiteNumber, truncateText, } from "./trace-aux";
import {
  type ChatTracePayload,
  MAX_ERROR_CHARS,
  MAX_TEXT_FIELD_CHARS,
  MAX_TOOL_CALLS,
  MAX_TRACE_CONTENT_CHARS,
  MAX_TRACE_SECTIONS,
  type TraceAttempt,
  type TraceAttemptRow,
  type TraceMessage,
  type TraceMessageRow,
  type TraceToolCall,
  type TraceToolResult,
} from "./trace-types";

export function buildTraceAttempt(row: TraceAttemptRow,): TraceAttempt {
  return {
    id: row.id,
    parentAttemptId: row.parent_attempt_id,
    actorId: row.actor_id,
    modelId: row.model_id,
    provider: row.provider,
    status: row.status,
    cancelReason: row.cancel_reason,
    cancelSource: row.cancel_source,
    cancelDetail: truncateText(row.cancel_reason_detail, MAX_ERROR_CHARS,),
    errorMessage: truncateText(row.error_message, MAX_ERROR_CHARS,),
    startedAt: row.started_at,
    completedAt: row.completed_at,
    generationTimeMs: row.generation_time_ms,
    streamingChunksReceived: row.streaming_chunks_received,
    streamingCharsReceived: row.streaming_chars_received,
    repetitionScore: row.repetition_score,
    stepIndex: row.step_index,
    totalSteps: row.total_steps,
    continuationCount: row.continuation_count,
    responseCountInTurn: row.response_count_in_turn,
    deliveryConfirmedAt: row.delivery_confirmed_at,
    usage: {
      promptTokens: row.prompt_tokens,
      completionTokens: row.completion_tokens,
      totalTokens: row.total_tokens,
    },
  };
}

export function buildTraceMessage(row: TraceMessageRow,): TraceMessage {
  const plaintext = resolvePlaintext(row,);
  const preview = truncateText(plaintext, MAX_TRACE_CONTENT_CHARS,);
  const toolResult = parseToolResult(row.metadata,);
  return {
    id: row.id,
    role: row.role,
    contentType: row.content_type,
    actorId: row.actor_id,
    parentId: row.parent_id,
    createdAt: row.created_at,
    modelId: row.model_id,
    provider: row.provider,
    status: row.status,
    tokenCounts: {
      prompt: row.token_count_prompt,
      completion: row.token_count_completion,
      total: row.token_count_total,
    },
    generationTimeMs: row.generation_time_ms,
    tokensPerSecond: row.tokens_per_second,
    contentAvailable: plaintext !== null,
    contentPreview: plaintext === null ? null : preview,
    contentTruncated: plaintext !== null && plaintext.length > MAX_TRACE_CONTENT_CHARS,
    toolCalls: parseToolCalls(row.tool_calls,),
    toolResult: row.content_type === "tool_result" || toolResult.toolCallId ? toolResult : null,
    quality: parseQuality(row.metadata,),
  };
}

/** Usage semantics: per-call attempt rows only; never add message totals. */
export function buildTraceUsage(
  attempts: readonly TraceAttemptRow[],
  target: TraceMessageRow,
): ChatTracePayload["usage"] {
  const perCall = attempts.map((row,) => ({
    attemptId: row.id,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    totalTokens: row.total_tokens,
  }));

  const cumulative = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    attemptsWithUsage: 0,
  };

  for (const row of attempts) {
    const hasUsage = row.prompt_tokens !== null || row.completion_tokens !== null || row.total_tokens !== null;
    if (!hasUsage) { continue; }
    cumulative.attemptsWithUsage++;
    cumulative.promptTokens += row.prompt_tokens ?? 0;
    cumulative.completionTokens += row.completion_tokens ?? 0;
    cumulative.totalTokens += row.total_tokens ?? 0;
  }

  return {
    basis: "attempts",
    perCall,
    cumulative,
    message: {
      promptTokens: target.token_count_prompt,
      completionTokens: target.token_count_completion,
      totalTokens: target.token_count_total,
    },
  };
}

function resolvePlaintext(row: Pick<TraceMessageRow, "content" | "content_plaintext" | "key_id">,): string | null {
  if (typeof row.content_plaintext === "string") { return row.content_plaintext; }
  if (row.key_id) { return null; }
  return typeof row.content === "string" ? row.content : null;
}

export function compareMessages(a: { created_at: string; id: string }, b: { created_at: string; id: string },): number {
  return a.created_at.localeCompare(b.created_at,) || a.id.localeCompare(b.id,);
}

export function collectToolCallIds(rows: readonly TraceMessageRow[],): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    for (const call of parseToolCalls(row.tool_calls,)) {
      if (call.id) { ids.add(call.id,); }
    }

    const meta = parseToolResult(row.metadata,);
    if (meta.toolCallId) { ids.add(meta.toolCallId,); }
  }

  return ids;
}

export function parseToolCalls(raw: string | null,): TraceToolCall[] {
  if (!raw) { return []; }
  const parsed = jsonParseOr<unknown>(raw, null,);
  if (!Array.isArray(parsed,)) { return []; }
  const calls: TraceToolCall[] = [];
  for (const item of parsed.slice(0, MAX_TOOL_CALLS,)) {
    if (!isRecord(item,)) { continue; }
    const id = typeof item["id"] === "string" ? truncateText(item["id"], MAX_TEXT_FIELD_CHARS,) : null;
    const fn = isRecord(item["function"],) ? item["function"] : null;
    const name = fn && typeof fn["name"] === "string"
      ? truncateText(fn["name"], MAX_TEXT_FIELD_CHARS,)
      : null;

    if (id !== null || name !== null) { calls.push({ id, name, },); }
  }

  return calls;
}

export function parseToolResult(metadataRaw: string | null,): TraceToolResult {
  if (!metadataRaw) { return { toolCallId: null, toolName: null, toolError: false, }; }
  const metadata = jsonParseOr<unknown>(metadataRaw, null,);
  if (!isRecord(metadata,)) { return { toolCallId: null, toolName: null, toolError: false, }; }
  const toolCallId = typeof metadata["tool_call_id"] === "string"
    ? truncateText(metadata["tool_call_id"], MAX_TEXT_FIELD_CHARS,)
    : null;

  const toolName = typeof metadata["tool_name"] === "string"
    ? truncateText(metadata["tool_name"], MAX_TEXT_FIELD_CHARS,)
    : null;

  return {
    toolCallId,
    toolName,
    toolError: metadata["tool_error"] === true,
  };
}

function parseQuality(metadataRaw: string | null,): TraceMessage["quality"] {
  if (!metadataRaw) { return null; }
  const metadata = jsonParseOr<unknown>(metadataRaw, null,);
  if (!isRecord(metadata,)) { return null; }
  const quality = metadata["quality"];
  if (!isRecord(quality,)) { return null; }
  const presetName = typeof quality["presetName"] === "string"
    ? truncateText(quality["presetName"], MAX_TEXT_FIELD_CHARS,)
    : null;

  const insertKind = typeof quality["insertKind"] === "string"
    ? truncateText(quality["insertKind"], MAX_TEXT_FIELD_CHARS,)
    : null;

  const finishReason = typeof quality["finishReason"] === "string"
    ? truncateText(quality["finishReason"], MAX_TEXT_FIELD_CHARS,)
    : null;

  const repetitionRate = typeof quality["repetitionRate"] === "number" && Number.isFinite(quality["repetitionRate"],)
    ? quality["repetitionRate"]
    : null;

  return { presetName, insertKind, finishReason, repetitionRate, };
}

export function parseLayerTrace(metadataRaw: string | null,): PersistedLayerTrace | null {
  if (!metadataRaw) { return null; }
  const metadata = jsonParseOr<unknown>(metadataRaw, null,);
  if (!isRecord(metadata,)) { return null; }
  const quality = metadata["quality"];
  if (!isRecord(quality,)) { return null; }
  const rawTrace = quality["layerTrace"];
  if (!isRecord(rawTrace,)) { return null; }

  const rawSections = Array.isArray(rawTrace["sections"],) ? rawTrace["sections"] : [];
  const sections: PersistedSectionTrace[] = [];
  for (const item of rawSections.slice(0, MAX_TRACE_SECTIONS,)) {
    if (!isRecord(item,)) { continue; }
    const name = typeof item["name"] === "string"
      ? truncateText(item["name"], MAX_TEXT_FIELD_CHARS,)
      : null;

    if (name === null) { continue; }
    sections.push({
      name,
      chars: finiteNumber(item["chars"],),
      tokens: finiteNumber(item["tokens"],),
      dropped: item["dropped"] === true,
    },);
  }

  const rawCompression = rawTrace["compression"];
  let compression: PersistedLayerTrace["compression"];
  if (isRecord(rawCompression,)) {
    const droppedSections = Array.isArray(rawCompression["droppedSections"],)
      ? rawCompression["droppedSections"]
        .slice(0, MAX_TRACE_SECTIONS,)
        .filter((name,): name is string => typeof name === "string")
        .map((name,) => truncateText(name, MAX_TEXT_FIELD_CHARS,) ?? "")
      : [];

    compression = {
      droppedTokens: finiteNumber(rawCompression["droppedTokens"],),
      droppedSections,
      compacted: rawCompression["compacted"] === true,
      compactedTokens: finiteNumber(rawCompression["compactedTokens"],),
      ...(typeof rawCompression["overBudgetTokens"] === "number" &&
          Number.isFinite(rawCompression["overBudgetTokens"],)
        ? { overBudgetTokens: rawCompression["overBudgetTokens"], }
        : {}),
    };
  }

  return {
    sections,
    ...(rawTrace["truncated"] === true || rawSections.length > MAX_TRACE_SECTIONS ? { truncated: true, } : {}),
    ...(compression ? { compression, } : {}),
  };
}

export function findSiblingLayerTrace(rows: readonly TraceMessageRow[], targetId: string,): PersistedLayerTrace | null {
  for (const row of rows) {
    if (row.id === targetId) { continue; }
    if (row.role !== "assistant") { continue; }
    const trace = parseLayerTrace(row.metadata,);
    if (trace) { return trace; }
  }

  return null;
}
