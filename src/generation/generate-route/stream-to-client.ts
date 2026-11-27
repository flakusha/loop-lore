// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 390

/**
 * StreamToClient — streaming (SSE) generation path for
 * POST /api/generation/generate. Pure refactor from generate-route.ts.
 *
 * Prior fixes: BUG-generation-error-handling-gaps-detector-abort-void-promises
 * (abort check after chunk, explicit .catch on async voids, empty-content
 * rejection); TASK-stop-and-respond-interrupt-semantics (lastRenderedChunkIndex
 * per enqueue, done frame with cancelled:true, telemetry gated on
 * deliveryConfirmed, client-disconnect forwards abort to side-effect jobs);
 * BUG-stream-cancel-leaves-attempt-stuck-processing-forever-no-cle (cancel →
 * streamCancelCleanup: status Cancelled + buffer done, never Failed).
 */

import type { Kysely, } from "kysely";
import type { CompressionMetadata, } from "../../assistant/prompt/types";
import { authorCarriageIfEnabled, } from "../../chat/service/carriage-authoring";
import type { Config, } from "../../config/schema";
import { CancelReason, CancelSource, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import type { ResourceManager, } from "../../llm";
import { getLogger, } from "../../logger";
import { extractAndStoreMemories, } from "../../memory";
import { isTelemetryEnabled, record, } from "../../telemetry/service";
import { GenerationCancelledError, } from "../cancellation-actions/error";
import {
  activeGenerations,
  cancelGeneration,
  failGeneration,
  processStreamingChunk,
} from "../cancellation-manager";
import type {
  ChunkEvent,
  GenerateRequest as ProviderRequest,
  GenerateResponse,
  LLMProvider,
} from "../providers/types";
import { scheduledCallWithFailover, } from "../scheduler";
import { getOrCreateBuffer, scheduleBufferCleanup, } from "../stream-buffer";
import type { GenerationMessage, } from "../types";
import { streamCancelCleanup, } from "./cancel-stream";
import { dispatchChatGeneration, } from "./chat-peer-offload";
import { buildGenerationResult, storeGenerationResult, } from "./persist";
import { renderToolCallBlock, sseData, } from "./sse-utils";
import { flushChunk, recordLastRendered, } from "./stream-flush";
import { buildToolCallAssistantMessage, toGenerationToolCalls, } from "./stream-messages";
import { executeToolCalls, MAX_TOOL_ROUNDS, } from "./tool-execution";
import type { GenerateRequest, } from "./types";

/** */
export interface StreamToClientOpts {
  input: GenerateRequest;
  database: Kysely<DB>;
  messages: GenerationMessage[];
  cfg: Config;
  userId?: string;
  attemptId: string;
  modelId: string;
  providerName: string;
  providerReq: ProviderRequest;
  failoverList: { name: string; provider: LLMProvider }[];
  /** Compression metadata from prompt assembly (TASK-ctx-metrics); zeroed when omitted (tests). */
  compression?: CompressionMetadata;
  /** Scheduler override (tests); production uses the process-wide manager. */
  scheduler?: ResourceManager;
}

/** Zero compression baseline when the caller omits metadata (tests). */
const NO_COMPRESSION: CompressionMetadata = {
  droppedTokens: 0,
  droppedSections: [],
  compacted: false,
  compactedTokens: 0,
};

/**
 * @param root0
 * @param root0.input
 * @param root0.database
 * @param root0.messages
 * @param root0.cfg
 * @param root0.userId
 * @param root0.attemptId
 * @param root0.modelId
 * @param root0.providerName
 * @param root0.providerReq
 * @param root0.failoverList
 * @param root0.scheduler
 * @throws {Error}
 * @throws {Error}
 * @returns {Response}
 */
export function streamToClient({
  input,
  database,
  messages,
  cfg,
  userId,
  attemptId,
  modelId,
  providerName,
  providerReq,
  failoverList,
  compression = NO_COMPRESSION,
  scheduler,
}: StreamToClientOpts,): Response {
  let streamError: string | undefined;
  let accumulatedContent = "";
  let accumulatedThinking = "";
  let abortController: AbortController | null = null;
  const buffer = getOrCreateBuffer(input.chatId,);
  const log = getLogger().child({ module: "generate-route", },);
  const streamStartedAtMs = Date.now();
  const collectedToolCalls: { id: string; type: "function"; function: { name: string; arguments: string } }[] = [];

  const sseStream = new ReadableStream({
    /**
     * @param {unknown} controller
     * @throws {Error}
     * @throws {Error}
     * @returns {Promise<void>}
     */
    async start(controller,) {
      try {
        abortController = new AbortController();
        const trackerSignal = providerReq.signal;
        if (trackerSignal) {
          if (trackerSignal.aborted) {
            abortController.abort(trackerSignal.reason,);
          } else {
            trackerSignal.addEventListener("abort", () => {
              abortController?.abort(trackerSignal.reason,);
            }, { once: true, },);
          }
        }

        // Captured once so the tool-call loop and the federation dispatch seam
        // share one signal; `abortController` is reassigned nowhere below.
        const turnSignal = abortController?.signal;

        let currentMessages = messages;
        let finalResponse: GenerateResponse | null = null;
        const allToolResults: GenerationMessage[] = [];
        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          let roundContent = "";
          let _roundThinking = "";

          // One handler for both hops: a peer's chunks and a local retry's
          // chunks reach the client through exactly the same code, so nothing
          // is emitted by a path the other one cannot see.
          const onChunk = (chunk: ChunkEvent,): void => {
            if (abortController?.signal.aborted) { return; }
            if (chunk.type === "content" && chunk.content) {
              accumulatedContent += chunk.content;
              roundContent += chunk.content;
              void processStreamingChunk({ attemptId, chunk: chunk.content, db: database, },)
                .catch((error: unknown,) => {
                  log.error("Streaming chunk detection failed", error instanceof Error ? error : undefined,);
                },);

              const seq = flushChunk(controller, buffer, sseData({ type: "content", content: chunk.content, },),);
              recordLastRendered(attemptId, seq,);
            } else if (chunk.type === "thinking" && chunk.content) {
              accumulatedThinking += chunk.content;
              _roundThinking += chunk.content;
              const seq = flushChunk(controller, buffer, sseData({ type: "thinking", content: chunk.content, },),);
              recordLastRendered(attemptId, seq,);
            }

            // BUG-generation-error-handling-gaps: throwIfAborted AFTER
            // processing each chunk so cancellation terminates accumulation
            // promptly (not only at start).
            abortController?.signal.throwIfAborted();
          };

          // Federation offload (TASK-federation-offload-adopt-dispatch-in-the-chat-turn-call-site):
          // routing resolves BEFORE the scheduler is entered. A peer is never a
          // member of `failoverList` — a peer is never an `LLMProvider` — so
          // `local` is the caller's own unchanged `scheduledCallWithFailover`
          // thunk. With federation off (the default) this is one extra call
          // frame and zero extra queries.
          const response = await dispatchChatGeneration({
            database,
            config: cfg,
            chatId: input.chatId,
            attemptId,
            providerName,
            modelId,
            messages: currentMessages,
            ...(providerReq.params.temperature === undefined ? {} : { temperature: providerReq.params.temperature, }),
            ...(providerReq.params.maxTokens === undefined ? {} : { maxTokens: providerReq.params.maxTokens, }),
            ...(turnSignal === undefined ? {} : { signal: turnSignal, }),
            onChunk,
            local: () =>
              scheduledCallWithFailover({
                id: `${attemptId}:round-${round}`,
                failoverList,
                req: { ...providerReq, messages: currentMessages, signal: turnSignal, },
                handler: onChunk,
                scheduler,
              },),
          },);

          if (!response.toolCalls || response.toolCalls.length === 0) {
            finalResponse = response;
            break;
          }

          collectedToolCalls.push(...toGenerationToolCalls(response.toolCalls,),);
          for (const tc of response.toolCalls) {
            const tcFrame = sseData({ type: "tool_call", toolCall: tc, },);
            const seq = flushChunk(controller, buffer, tcFrame,);
            recordLastRendered(attemptId, seq,);
            buffer.append(
              "tool_call",
              renderToolCallBlock(tc.function.name, tc.function.arguments,),
            );
          }

          currentMessages = [
            ...currentMessages,
            buildToolCallAssistantMessage(roundContent, response.toolCalls,),
          ];

          const toolResults = await executeToolCalls(response.toolCalls, {
            db: database,
            actorId: input.actorId,
            chatId: input.chatId,
            allowedToolNames: Array.from(providerReq.tools ?? [], (t,) => t.function.name,),
          },);

          currentMessages = [...currentMessages, ...toolResults,];
          allToolResults.push(...toolResults,);
        }

        if (!finalResponse) {
          throw new Error(`Tool call loop exceeded max rounds (${MAX_TOOL_ROUNDS})`,);
        }

        const finalCancelled = finalResponse.finishReason === "cancelled";
        const result = buildGenerationResult(
          {
            ...finalResponse,
            content: finalResponse.content || accumulatedContent,
            thinking: finalResponse.thinking || accumulatedThinking || undefined,
            toolCalls: collectedToolCalls.length > 0 ? collectedToolCalls : undefined,
          },
          finalCancelled,
          finalCancelled ? CancelReason.UserCancel : undefined,
          Date.now() - streamStartedAtMs,
        );

        // BUG-generation-error-handling-gaps: reject empty streamed content.
        if (!result.content.trim() && !finalCancelled) {
          throw new Error(`LLM returned empty content (finishReason=${finalResponse.finishReason})`,);
        }

        const messageId = await storeGenerationResult({
          db: database,
          attemptId,
          result,
          chatId: input.chatId,
          parentMessageId: input.parentMessageId,
          actorId: input.actorId,
          modelId,
          provider: providerName,
          continuationNumber: input.continuationNumber,
        },);
        // Tool results are persisted inline by executeToolCalls when ctx.db is
        // present (BUG-tool-call-result-no-frontend-rendering); no follow-up
        // batch persist needed here. Inline rows trace correlation through
        // `metadata.tool_call_id`; `parent_id` stays null because the assistant
        // message id only exists after `storeGenerationResult` lands.

        const activeForDone = activeGenerations.get(attemptId,);
        const isCancelled = finalResponse.finishReason === "cancelled";
        const doneFrame = sseData({
          type: "done",
          messageId,
          attemptId,
          content: result.content,
          finishReason: finalResponse.finishReason,
          tokenUsage: result.tokenUsage,
          cancelled: isCancelled,
          lastRenderedChunkIndex: activeForDone?.lastRenderedChunkIndex ?? -1,
        },);

        const doneSeq = flushChunk(controller, buffer, doneFrame,);
        if (activeForDone) {
          activeForDone.lastRenderedChunkIndex = doneSeq;
          // Stop-and-respond: only mark deliveryConfirmed when the full
          // response (not the cancelled/truncated subset) was flushed.
          // Undelivered output leaves the flag false so billing skips it.
          activeForDone.deliveryConfirmed = !isCancelled;
        }

        if (isTelemetryEnabled() && activeForDone?.deliveryConfirmed) {
          // BUG-generation-error-handling-gaps: only generation.completed
          // when the full response was flushed; billing gates on
          // delivery_confirmed_at NOT NULL.
          void record(database, {
            eventType: "generation.completed",
            userId,
            chatId: input.chatId,
            data: {
              promptTokens: result.tokenUsage.promptTokens,
              completionTokens: result.tokenUsage.completionTokens,
              totalTokens: result.tokenUsage.totalTokens,
              latencyMs: Date.now() - streamStartedAtMs,
              model: modelId,
              provider: providerName,
              finishReason: finalResponse.finishReason,
              lastRenderedChunkIndex: activeForDone.lastRenderedChunkIndex,
              deliveryConfirmed: true,
              compression: { ...compression, },
            },
          },).catch((error: unknown,) => {
            log.error("Telemetry record failed", error instanceof Error ? error : undefined,);
          },);
        } else if (isTelemetryEnabled()) {
          // Stop-and-respond: explicit analytics for truncation (no billing).
          void record(database, {
            eventType: "generation.truncated",
            userId,
            chatId: input.chatId,
            data: {
              promptTokens: result.tokenUsage.promptTokens,
              completionTokens: result.tokenUsage.completionTokens,
              totalTokens: result.tokenUsage.totalTokens,
              model: modelId,
              provider: providerName,
              finishReason: finalResponse.finishReason,
              lastRenderedChunkIndex: activeForDone?.lastRenderedChunkIndex ?? -1,
              deliveryConfirmed: false,
            },
          },).catch((error: unknown,) => {
            log.error("Telemetry truncation record failed", error instanceof Error ? error : undefined,);
          },);
        }

        // BUG-generation-error-handling-gaps: explicit .catch on memory.
        // Memory extraction runs only when the full response was delivered —
        // we don't want to memorize partial output the user never saw.
        if (activeForDone?.deliveryConfirmed) {
          void extractAndStoreMemories(database, {
            actorId: input.actorId,
            chatId: input.chatId,
            messageId,
            sourceMessageIds: [messageId,],
            extractionKind: "single_response",
            aiContent: result.content,
            config: cfg,
            userId,
          },).catch((error: unknown,) => {
            log.error("Memory extraction failed", error instanceof Error ? error : undefined,);
          },);

          // Hidden carriage authoring (epic-hidden-carriage-context):
          // best-effort background estimate of the chat's episode-context
          // TOML. Explicit .catch so a hook failure cannot surface as an
          // unhandled rejection.
          void authorCarriageIfEnabled(database, {
            chatId: input.chatId,
            aiContent: result.content,
            config: cfg,
            userId,
          },).catch((error: unknown,) => {
            log.error("Carriage authoring failed", error instanceof Error ? error : undefined,);
          },);
        }

        buffer.append("stream-update", accumulatedContent,);
        buffer.signalDone();
        scheduleBufferCleanup(input.chatId,);

        controller.close();
      } catch (error) {
        const err = error as Error;
        // BUG-stream-cancel: classify cancel first so the persisted
        // cancel_reason_detail carries the real reason, not the generic
        // wire message (BUG-sse-streams-leak kept the wire generic).
        const isCancel = err instanceof GenerationCancelledError ||
          err.name === "AbortError" ||
          (err.cause instanceof GenerationCancelledError);

        if (isCancel) {
          await streamCancelCleanup({
            db: database,
            attemptId,
            chatId: input.chatId,
            error,
            streamError: err instanceof GenerationCancelledError ? (err.detail || err.message) : err.message,
            accumulatedContent,
            buffer,
            controller,
          },);

          return;
        }

        // Non-cancel: full detail to log/attempt; generic wire message.
        log.error("Generation stream failed", error instanceof Error ? error : undefined,);
        streamError = "Generation failed";

        try {
          await failGeneration({ attemptId, error: error as Error, db: database, },);
        } catch {
          /* empty */
        }

        buffer.signalError(streamError,);
        scheduleBufferCleanup(input.chatId,);

        controller.enqueue(new TextEncoder().encode(sseData({ type: "error", error: streamError, },),),);
        controller.close();
      }
    },
    /**
     * @returns {void}
     */
    cancel() {
      // Client disconnect: tear down the provider call AND propagate the
      // stop-and-respond fan-out. lastRenderedChunkIndex was last updated
      // on the synchronous enqueue that handed the chunk to the transport,
      // so we record exactly what the user actually saw.
      abortController?.abort();
      const active = activeGenerations.get(attemptId,);
      if (active) {
        active.deliveryConfirmed = false;
        cancelGeneration({
          attemptId,
          reason: CancelReason.UserCancel,
          source: CancelSource.User,
          detail: "client disconnected",
        },);
      }
    },
  },);

  return new Response(sseStream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  },);
}
