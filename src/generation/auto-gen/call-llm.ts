// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 260
/**
 * LLM invocation step for auto-generation.
 *
 * Classifies the user's intent (auxiliary model), resolves streaming vs
 * non-streaming, builds the failover list, and performs the call — feeding
 * streamed chunks to the repetition/policy detector and the render buffer.
 *
 * BUG-generation-error-handling-gaps-detector-abort-void-promises:
 * - Detector also feeds the non-streaming path (was previously skipped).
 * - Abort is checked AFTER each chunk via `throwIfAborted`, making
 *   cancellation effective mid-stream (not only at start).
 * - Empty content is rejected as an error instead of returning "".
 *
 * Stop-and-respond interrupt (TASK-stop-and-respond-interrupt-semantics):
 * - The provider AbortSignal is wired through from the active generation
 *   tracker (already on dev) so user-initiated Stop unblocks the provider
 *   stream synchronously.
 * - On abort the call returns the partial text already accumulated, which
 *   is exactly what the SSE path flushed before the abort fired — this
 *   keeps the auto-gen path symmetric with the manual generate route.
 * - `lastRenderedChunkIndex` is updated on each successful buffer append
 *   so the cancel path can persist the truncation point the user saw.
 */
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { getLogger, type Logger, } from "../../logger";
import { createStreamingSanitizer, } from "../../regex/html-sanitize";
import {
  type AssistantTuningOverride,
  AUTO_GEN_SHORT_REPLY_MAX_TOKENS,
  resolveAutoGenSamplingParams,
} from "../assistant-tuning";
import { activeGenerations, processStreamingChunk, } from "../cancellation-manager";
import type { ChunkEvent, UserApiKeyResolver, } from "../providers/types";
import { AUTO_GEN, } from "../routing/task-signal";
import type { GenerationMessage, TokenUsage, } from "../types";
import { classifyIntent, } from "./classify-intent";
import type { GenDeps, } from "./deps";
import { renderStreamMessage, renderStreamMessageWithSanitizer, } from "./stream-render";

/** */
export interface CallLlmOpts {
  d: GenDeps;
  database: Kysely<DB>;
  config: Config;
  chatId: string;
  /** Null for initial greeting (no parent message → no render buffer). */
  parentMessageId: string | null;
  userMessage?: string;
  /** Validated per-chat `gm_config.assistantTuning` override (null axis = no override). */
  assistantTuning?: AssistantTuningOverride;
  /** Resolved provider/request context. */
  resolved: {
    resolvedModel: string;
    resolvedProviderName: string;
    resolvedApiKey?: string;
    /** Strict-select chat pin (Slice 5): single-candidate failover, no rescue. */
    pinned?: boolean;
    resolveApiKey: UserApiKeyResolver;
    /** BYO-seam user id for shared-ledger pool attribution (Slice 8). */
    userId?: string;
    provider: { capabilities: { streaming: boolean } };
  };
  prompt: { messages: GenerationMessage[] };
  tracking?: { attemptId: string; abortSignal: AbortSignal };
  actorName: string;
  chatStreaming: number | null | undefined;
  /** Request ID from HTTP middleware for traceability. */
  requestId?: string;
}

/** */
export interface CallLlmResult {
  content: string;
  thinking: string | undefined;
  tokenUsage: TokenUsage;
  finishReason: "stop" | "length" | "error" | "cancelled";
}

/**
 * Update lastRenderedChunkIndex on the active generation record. No-op
 * when the attempt is no longer in flight (e.g. it completed while we
 * were still flushing chunks). The buffer's append() returns the
 * sequence number the cancel path uses as the truncation marker.
 * @param attemptId
 * @param seq
 */
function bumpLastRendered(attemptId: string | undefined, seq: number,): void {
  if (!attemptId) { return; }
  const active = activeGenerations.get(attemptId,);
  if (active) { active.lastRenderedChunkIndex = seq; }
}

/**
 * Intent-classifier short-reply heuristic; skipped when the per-chat override pins maxTokens.
 * @param opts
 * @param opts.assistantTuning
 * @param opts.userMessage
 * @param opts.config
 * @param opts.database
 * @param opts.log
 */
async function detectShortReply(opts: {
  assistantTuning?: AssistantTuningOverride;
  userMessage?: string;
  config: Config;
  database: Kysely<DB>;
  log: Logger;
},): Promise<boolean> {
  if ((opts.assistantTuning?.maxTokens ?? null) !== null) { return false; }
  if (!opts.userMessage) { return false; }
  const intent = await classifyIntent(opts.userMessage, opts.config, opts.database,);
  if (!intent?.shortReply || intent.confidence <= 0.7) { return false; }
  opts.log.info("Auxiliary model: short reply detected", {
    intent: intent.intent,
    confidence: intent.confidence,
    maxTokens: AUTO_GEN_SHORT_REPLY_MAX_TOKENS,
  },);

  return true;
}

/**
 * Run the LLM call for a generated message.
 * @param opts
 * @returns The accumulated content, thinking, token usage, and finish reason.
 * @throws {Error}
 */
export async function callLlm(opts: CallLlmOpts,): Promise<CallLlmResult> {
  const {
    d,
    database,
    config,
    chatId,
    parentMessageId,
    userMessage,
    assistantTuning,
    resolved,
    prompt,
    tracking,
    actorName,
    chatStreaming,
    requestId,
  } = opts;

  const log = getLogger().child({ module: "auto-gen", },);

  const shortReply = await detectShortReply({ assistantTuning, userMessage, config, database, log, },);
  const { temperature, maxTokens, } = resolveAutoGenSamplingParams({ tuning: assistantTuning, shortReply, },);

  let accumulatedContent = "";
  let accumulatedThinking: string | undefined;
  let tokenUsage: TokenUsage;
  let finishReason: "stop" | "length" | "error" | "cancelled";
  const configDefault = config.generation.defaultStream;
  const providerCapable = resolved.provider.capabilities.streaming;
  const canStream = chatStreaming === 1 ||
    (chatStreaming == null && configDefault === true) ||
    (chatStreaming == null && configDefault == null && providerCapable);

  const buffer = parentMessageId ? d.getOrCreateBuffer(chatId,) : undefined;

  const failoverList = d.buildFailoverList(resolved.resolvedProviderName, config, AUTO_GEN, {
    pinned: resolved.pinned,
  },);

  log.debug("calling LLM", { streaming: canStream, failoverCount: failoverList.length, requestId, },);
  const genReq = {
    model: resolved.resolvedModel,
    messages: prompt.messages,
    apiKey: resolved.resolvedApiKey,
    resolveApiKey: resolved.resolveApiKey,
    ledgerUserId: resolved.userId,
    params: { temperature, maxTokens, },
    signal: tracking?.abortSignal,
    // Exec-log context for the auto-gen dispatch (both stream + non-stream
    // paths share this request). `tracking` is undefined for an initial
    // greeting with no parent message: that logs turn_id null, never a
    // fabricated id.
    harness: { taskType: AUTO_GEN.taskType, task: "auto-gen", turnId: tracking?.attemptId, },
  };

  const streamSanitizer = canStream ? createStreamingSanitizer() : null;
  if (canStream) {
    if (!tracking) {
      log.warn("Streaming without generation tracking — repetition/policy detection disabled", {
        chatId,
        requestId,
      },);
    }

    const finalResponse = await d.callWithFailover(
      failoverList,
      genReq,
      (chunk: ChunkEvent,) => {
        if (tracking?.abortSignal.aborted) { return; }
        if (chunk.type === "content" && chunk.content) {
          accumulatedContent += chunk.content;
          if (tracking) {
            void processStreamingChunk({ attemptId: tracking.attemptId, chunk: chunk.content, db: database, },)
              .catch((error: unknown,) => {
                log.error("Streaming chunk detection failed", error instanceof Error ? error : undefined,);
              },);
          }

          if (buffer && streamSanitizer) {
            const seq = buffer.append(
              "stream-update",
              {
                html: renderStreamMessageWithSanitizer(
                  actorName,
                  accumulatedContent,
                  tracking?.attemptId ?? "",
                  d.markedParse,
                  streamSanitizer,
                  {
                    thinking: accumulatedThinking,
                  },
                ),
                text: accumulatedContent,
              },
            );

            bumpLastRendered(tracking?.attemptId, seq,);
          }
        } else if (chunk.type === "thinking" && chunk.content) {
          accumulatedThinking = (accumulatedThinking ?? "") + chunk.content;
        }

        // BUG-generation-error-handling-gaps: throwIfAborted AFTER processing
        // each chunk so cancellation terminates accumulation promptly.
        tracking?.abortSignal.throwIfAborted();
      },
    );

    tokenUsage = finalResponse.usage;

    finishReason = finalResponse.finishReason;
  } else {
    const response = await d.callWithFailover(failoverList, genReq,);
    // BUG-generation-error-handling-gaps: detector also fed on non-stream.
    if (tracking && response.content) {
      void processStreamingChunk({ attemptId: tracking.attemptId, chunk: response.content, db: database, },)
        .catch((error: unknown,) => {
          log.error("Non-stream response detection failed", error instanceof Error ? error : undefined,);
        },);
    }

    accumulatedContent = response.content;
    accumulatedThinking = response.thinking;
    tokenUsage = response.usage;

    finishReason = response.finishReason;
    if (buffer) {
      const seq = buffer.append(
        "stream-update",
        {
          html: renderStreamMessage(actorName, accumulatedContent, tracking?.attemptId ?? "", d.markedParse, {
            thinking: accumulatedThinking,
          },),
          text: accumulatedContent,
        },
      );

      bumpLastRendered(tracking?.attemptId, seq,);
    }
  }

  log.info("LLM response", { contentLength: accumulatedContent.length, finishReason, ...tokenUsage, },);

  // BUG-generation-error-handling-gaps: reject empty content (cancellations
  // are allowed to return empty so retry paths can short-circuit).
  if (!accumulatedContent.trim() && finishReason !== "cancelled") {
    log.warn("LLM produced empty content — rejecting as empty response", { finishReason, tokenUsage, requestId, },);
    throw new Error(`LLM returned empty content (finishReason=${finishReason})`,);
  }

  return { content: accumulatedContent, thinking: accumulatedThinking, tokenUsage, finishReason, };
}
