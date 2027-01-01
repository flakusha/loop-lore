// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Persist — write a GenerationResult into the messages table and complete
 * generation attempt tracking.
 *
 * Extracted from generate-route.ts (pure refactor, no behavior change).
 */

import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import { randomUUID, } from "node:crypto";
import {
  ContentEncoding,
  MessageContentFormat,
  MessageContentType,
  MessageRole,
  MessageStatus,
  MessageVisibility,
} from "../../db/enums";
import type { CancelReason, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { toolCatalogStamp, } from "../../harness/tool-catalog";
import { indexMessageSearchTokens, } from "../../search";
import { jsonStringifyOr, safeJsonStringify, } from "../../utils";
import { completeGeneration, } from "../cancellation-manager";
import { buildQualityMetadata, qualityMetricsJson, repetitionRate, } from "../quality";
import type { InsertKind, PersistedLayerTrace, QualityMetrics, } from "../quality";
import type { GenerationResult, GenerationToolCall, TokenUsage, } from "../types";
import { encryptStoredContent, } from "./tool-result-persist";

interface StoreMessageOpts {
  database: Kysely<DB>;
  chatId: string;
  actorId: string;
  parentMessageId: string;
  result: GenerationResult;
  modelId: string;
  provider: string;
  continuationNumber?: number;
  /** Existing pending row (smart-regen variant) to fill in place. */
  targetMessageId?: string;
  /** Prompt preset/template name, when known (wave2 #1 provenance). */
  presetName?: string;
  /** Insert provenance; defaults to generated at this stamp caller. */
  insertKind?: InsertKind;
  /** Bounded per-assembly layer trace, when the assembly report is at hand. */
  layerTrace?: PersistedLayerTrace;
}

/**
 * @param root0
 * @param root0.database
 * @param root0.chatId
 * @param root0.actorId
 * @param root0.parentMessageId
 * @param root0.result
 * @param root0.modelId
 * @param root0.provider
 * @param root0.continuationNumber
 * @param root0.targetMessageId
 */
async function storeGeneratedMessage({
  database,
  chatId,
  actorId,
  parentMessageId,
  result,
  modelId,
  provider,
  continuationNumber,
  targetMessageId,
  presetName,
  insertKind,
  layerTrace,
}: StoreMessageOpts,): Promise<string> {
  const messageId = randomUUID();
  const status = result.cancelled ? MessageStatus.Partial : MessageStatus.Confirmed;

  // Encrypted rows carry content_encoding=identity + key_id set; the read
  // path keys on key_id presence, not content_encoding.
  const { storedContent, storedKeyId, } = await encryptStoredContent({
    database,
    chatId,
    actorId,
    plaintext: result.content,
  },);

  let toolCallsJson: string | null = null;
  if (result.toolCalls && result.toolCalls.length > 0) {
    const r = safeJsonStringify(result.toolCalls,);
    toolCallsJson = r.ok ? r.value : null;
  }

  const qm = qualityMetrics(result, { presetName, insertKind, layerTrace, },);

  // Smart-regen variant fill: update the pending placeholder row in place
  // (it already carries role/visibility/swipe_index) instead of inserting
  // yet another sibling row.
  if (targetMessageId !== undefined) {
    await database
      .updateTable("messages",)
      .set({
        content: storedContent,
        key_id: storedKeyId,
        // The FTS5 trigger indexes this shadow, not `content` (ciphertext
        // when at-rest encryption is on). Refresh it on regen fills too.
        content_plaintext: result.content,
        model_id: modelId,
        provider,
        token_count_prompt: result.tokenUsage.promptTokens,
        token_count_completion: result.tokenUsage.completionTokens,
        token_count_total: result.tokenUsage.totalTokens,
        // Path B latency scope: generation+tool-rounds only (cf. Path A end-to-end comment at auto-generation.ts startedAtMs).
        generation_time_ms: result.generationTimeMs,
        tokens_per_second: result.generationTimeMs > 0
          ? Math.round((result.tokenUsage.completionTokens / result.generationTimeMs) * 1000,)
          : null,
        // Merge, never replace: other metadata keys on this row must survive.
        // Guarded: a legacy corrupt (non-JSON) blob would make json_set throw,
        // so fall back to a fresh quality document on that row.
        metadata: sql<
          string
        >`case when json_valid(coalesce(messages.metadata, '{}')) then json_set(coalesce(messages.metadata, '{}'), '$.quality', json(${
          qualityMetricsJson(qm,)
        }), '$.tool_catalog', json(${jsonStringifyOr(toolCatalogStamp(),)})) else ${buildQualityMetadata(qm,)} end`,
        status,
        tool_calls: toolCallsJson,
      },)
      .where("id", "=", targetMessageId,)
      .execute();

    // Regen replaces the placeholder's content in place: re-index its tokens
    // (no-op unless ENABLE_TOKEN_INDEXING=1; the mirror makes it FTS-covered).
    await indexMessageSearchTokens(database, {
      messageId: targetMessageId,
      chatId,
      plaintext: result.content,
      keyId: storedKeyId,
      plaintextMirror: result.content,
    },);

    return targetMessageId;
  }

  await database
    .insertInto("messages",)
    .values({
      id: messageId,
      chat_id: chatId,
      actor_id: actorId,
      parent_id: parentMessageId,
      role: MessageRole.Assistant,
      content: storedContent,
      key_id: storedKeyId,
      content_plaintext: result.content,
      content_type: MessageContentType.Text,
      content_format: MessageContentFormat.Markdown,
      content_encoding: ContentEncoding.Identity,
      model_id: modelId,
      provider,
      token_count_prompt: result.tokenUsage.promptTokens,
      token_count_completion: result.tokenUsage.completionTokens,
      token_count_total: result.tokenUsage.totalTokens,
      generation_time_ms: result.generationTimeMs,
      tokens_per_second: result.generationTimeMs > 0
        ? Math.round((result.tokenUsage.completionTokens / result.generationTimeMs) * 1000,)
        : null,
      metadata: buildQualityMetadata(qm,),
      status,
      visibility: MessageVisibility.Visible,
      continuation_index: continuationNumber ?? null,
      tool_calls: toolCallsJson,
    },)
    .execute();

  // The mirror above feeds FTS5; blind tokens are only a fallback for rows
  // without one (no-op unless ENABLE_TOKEN_INDEXING=1).
  await indexMessageSearchTokens(database, {
    messageId,
    chatId,
    plaintext: result.content,
    keyId: storedKeyId,
    plaintextMirror: result.content,
  },);

  return messageId;
}

/**
 * Quality signals recorded next to a generated message (FEAT-062).
 * @param result - the generation result
 * @returns the repetition rate and the raw provider finish reason
 */
function qualityMetrics(
  result: GenerationResult,
  provenance?: Pick<QualityMetrics, "presetName" | "insertKind" | "layerTrace">,
): QualityMetrics {
  return {
    repetitionRate: repetitionRate(result.content,),
    finishReason: result.finishReason ?? "stop",
    insertKind: provenance?.insertKind ?? "generated",
    ...(provenance?.presetName ? { presetName: provenance.presetName, } : {}),
    ...(provenance?.layerTrace ? { layerTrace: provenance.layerTrace, } : {}),
  };
}

/**
 * Build a GenerationResult from a provider response.
 * @param response
 * @param response.content
 * @param response.thinking
 * @param response.toolCalls
 * @param response.finishReason
 * @param response.usage
 * @param response.usage.promptTokens
 * @param response.usage.completionTokens
 * @param response.usage.totalTokens
 * @param cancelled
 * @param cancelReason
 * @returns {GenerationResult}
 */
export function buildGenerationResult(
  response: {
    content: string;
    thinking?: string;
    toolCalls?: GenerationToolCall[];
    finishReason: string;
    usage: TokenUsage;
  },
  cancelled: boolean,
  cancelReason?: CancelReason,
  generationTimeMs = 0,
): GenerationResult {
  return {
    content: response.content,
    thinking: response.thinking,
    toolCalls: response.toolCalls && response.toolCalls.length > 0 ? response.toolCalls : undefined,
    tokenUsage: response.usage,
    generationTimeMs,
    finishReason: response.finishReason,
    cancelled,
    ...(cancelReason && { cancelReason, }),
  };
}

/**
 * Insert the generated message into the database and complete tracking.
 * Returns the new message ID.
 * @param opts
 * @param opts.db
 * @param opts.attemptId
 * @param opts.result
 * @param opts.chatId
 * @param opts.parentMessageId
 * @param opts.actorId
 * @param opts.modelId
 * @param opts.provider
 * @param opts.continuationNumber
 * @param opts.targetMessageId
 * @returns {Promise<string>}
 */
export async function storeGenerationResult(opts: {
  db: Kysely<DB>;
  attemptId: string;
  result: GenerationResult;
  chatId: string;
  parentMessageId: string;
  actorId: string;
  modelId: string;
  provider: string;
  continuationNumber?: number;
  targetMessageId?: string;
  presetName?: string;
  insertKind?: InsertKind;
  layerTrace?: PersistedLayerTrace;
},): Promise<string> {
  const messageId = await storeGeneratedMessage({
    database: opts.db,
    chatId: opts.chatId,
    actorId: opts.actorId,
    parentMessageId: opts.parentMessageId,
    result: opts.result,
    modelId: opts.modelId,
    provider: opts.provider,
    continuationNumber: opts.continuationNumber,
    targetMessageId: opts.targetMessageId,
    presetName: opts.presetName,
    insertKind: opts.insertKind,
    layerTrace: opts.layerTrace,
  },);

  await completeGeneration({ attemptId: opts.attemptId, result: opts.result, db: opts.db, },);

  return messageId;
}
