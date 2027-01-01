// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 405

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

import { CancelReason, CancelSource, } from "../../db/enums";
import { getLogger, } from "../../logger";
import { isTelemetryEnabled, record, } from "../../telemetry/service";
import { asError, } from "../../utils";
import { GenerationCancelledError, } from "../cancellation-actions/error";
import {
  activeGenerations,
  cancelGeneration,
  failGeneration,
  processStreamingChunk,
} from "../cancellation-manager";
import type { ChunkEvent, } from "../providers/types";
import { recoverXmlToolCalls, stripXmlToolCalls, } from "../providers/xml-tool-call-fallback";
import { noteCachedInputTokens, noteCascadeAffinity, } from "../routing/router";
import { scheduledCallWithFailover, } from "../scheduler";
import { getOrCreateBuffer, scheduleBufferCleanup, STREAM_THINKING_TYPE, } from "../stream-buffer";
import { streamCancelCleanup, } from "./cancel-stream";
import { dispatchChatGeneration, } from "./chat-peer-offload";

import { createToolLoopState as startToolLoop, } from "./loop-state";
import { buildGenerationResult, storeGenerationResult, } from "./persist";
import { backgroundFailureLogger, type GenerateRouteOpts, NO_COMPRESSION, runPostDeliverySideEffects, } from "./shared";
import { renderToolCallBlock, sseData, } from "./sse-utils";
import { flushChunk, recordLastRendered, } from "./stream-flush";
import { buildToolCallAssistantMessage, toGenerationToolCalls, } from "./stream-messages";
import { executeToolCalls, MAX_TOOL_ROUNDS, } from "./tool-execution";

/**
 * Emit only text that cannot be part of a split XML tag; hold the trailing
 * `<...` fragment until the next chunk (or the end of the round) completes it.
 * @param pending - held-back suffix from the previous chunk
 * @param chunk - new streamed text
 * @returns text safe to emit and the suffix to hold
 */
function splitStreamedXml(pending: string, chunk: string,): { emit: string; pending: string } {
  const combined = pending + chunk;
  // Hold from the last recognized OPENER, not the last "<": a closing tag
  // starts with "<" too and would otherwise leak a half-block to the client.
  const openers = [...combined.matchAll(/<(?:tool_call\b|function_calls\b|invoke\b|function=)/g,),];
  const lastOpen = openers.at(-1,)?.index ?? -1;
  if (lastOpen < 0) { return { emit: stripXmlToolCalls(combined,), pending: "", }; }
  return {
    emit: stripXmlToolCalls(combined.slice(0, lastOpen,),),
    pending: combined.slice(lastOpen,),
  };
}

/** Options for the streaming SSE delivery path. */
export type StreamToClientOpts = GenerateRouteOpts;

/**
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
  layerTrace,
  scheduler,
}: StreamToClientOpts,): Response {
  let streamError: string | undefined;
  let accumulatedContent = "";
  let xmlPending = "";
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

        let { currentMessages, finalResponse, allToolResults, } = startToolLoop(messages,);
        const turnState = { used: [] as string[], };
        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          let roundContent = "";
          let _roundThinking = "";

          // One handler for both hops: a peer's chunks and a local retry's
          // chunks reach the client through exactly the same code, so nothing
          // is emitted by a path the other one cannot see.
          const onChunk = (chunk: ChunkEvent,): void => {
            if (abortController?.signal.aborted) { return; }
            if (chunk.type === "content" && chunk.content) {
              const split = splitStreamedXml(xmlPending, chunk.content,);
              xmlPending = split.pending;
              if (split.emit) {
                accumulatedContent += split.emit;
                roundContent += split.emit;
                void processStreamingChunk({ attemptId, chunk: split.emit, db: database, },)
                  .catch(backgroundFailureLogger(log, "Streaming chunk detection failed",),);

                const seq = flushChunk(
                  controller,
                  buffer,
                  sseData({ type: "content", content: split.emit, },),
                  // Accumulated snapshot so md-mode consumers replay a growing
                  // document, not per-chunk deltas (contract rule 3).
                  accumulatedContent,
                );

                recordLastRendered(attemptId, seq,);
              }
            } else if (chunk.type === "thinking" && chunk.content) {
              accumulatedThinking += chunk.content;
              _roundThinking += chunk.content;
              // Dedicated buffer type carrying the accumulated thinking
              // snapshot: md-mode GET subscribers render it as thinking
              // frames and can never replace the assistant row with it.
              // The POST SSE bytes are unchanged (HTML mode byte-identical);
              // the GET emitter maps this type back to the legacy framing
              // in HTML mode.
              const seq = flushChunk(
                controller,
                buffer,
                sseData({ type: "thinking", content: chunk.content, },),
                accumulatedThinking,
                STREAM_THINKING_TYPE,
              );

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
            ...(providerReq.tools === undefined ? {} : { tools: providerReq.tools, }),
            params: providerReq.params,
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

          // Flush a held-back XML fragment at the round boundary; no client
          // frame may carry recovered tool-call markup.
          if (xmlPending) {
            const tail = stripXmlToolCalls(xmlPending,);
            if (tail) {
              accumulatedContent += tail;
              roundContent += tail;
              const seq = flushChunk(
                controller,
                buffer,
                sseData({ type: "content", content: tail, },),
                accumulatedContent,
              );

              recordLastRendered(attemptId, seq,);
            }

            xmlPending = "";
          }

          // XML tool-call fallback
          // (TASK-HARNESS-XML-TOOL-CALL-FALLBACK-PARSER-FOR-NON-OPENAI-FORMATS):
          // recover calls only when the provider-native parse produced none;
          // fails closed to the byte-identical response.
          const effective = recoverXmlToolCalls(response,);
          if (!effective.toolCalls || effective.toolCalls.length === 0) {
            finalResponse = effective;
            break;
          }

          collectedToolCalls.push(...toGenerationToolCalls(effective.toolCalls,),);
          for (const tc of effective.toolCalls) {
            const tcFrame = sseData({ type: "tool_call", toolCall: tc, },);
            const seq = flushChunk(controller, buffer, tcFrame,);
            recordLastRendered(attemptId, seq,);
            buffer.append(
              "tool_call",
              { html: renderToolCallBlock(tc.function.name, tc.function.arguments,), },
            );
          }

          currentMessages = [
            ...currentMessages,
            buildToolCallAssistantMessage(roundContent, effective.toolCalls,),
          ];

          const toolResults = await executeToolCalls(effective.toolCalls, {
            db: database,
            actorId: input.actorId,
            chatId: input.chatId,
            callerRole: "assistant",
            allowedToolNames: Array.from(providerReq.tools ?? [], (t,) => t.function.name,),
            turnState,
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
            content: stripXmlToolCalls(finalResponse.content || accumulatedContent,),
            thinking: finalResponse.thinking || accumulatedThinking || undefined,
            toolCalls: collectedToolCalls.length > 0 ? collectedToolCalls : undefined,
          },
          finalCancelled,
          finalCancelled ? CancelReason.UserCancel : undefined,
          Date.now() - streamStartedAtMs,
        );

        // BUG-generation-error-handling-gaps: reject empty streamed content.
        if (!result.content.trim() && !finalCancelled && collectedToolCalls.length === 0) {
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
          layerTrace,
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
          },).catch(backgroundFailureLogger(log, "Telemetry record failed",),);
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
          },).catch(backgroundFailureLogger(log, "Telemetry truncation record failed",),);
        }

        // Memory extraction runs only when the full response was delivered —
        // we don't want to memorize partial output the user never saw.
        if (activeForDone?.deliveryConfirmed) {
          // Cache affinity producer (Slice 9 residual): mirrors auto-gen
          // post-store — measured hit first, then the 1-token cascade
          // floor only when unmeasured.
          noteCachedInputTokens(providerName, modelId, result.tokenUsage.cachedInputTokens,);
          noteCascadeAffinity(providerName, modelId,);
          runPostDeliverySideEffects({ database, input, messageId, cfg, userId, aiContent: result.content, log, },);
        }

        // accumulatedContent holds the raw markdown accumulation on this
        // producer (XML tool-call markup stripped), so html/text stay the
        // same here — byte-identical to the pre-md-mode wire payload.
        buffer.append("stream-update", { html: accumulatedContent, text: accumulatedContent, },);
        buffer.signalDone();
        scheduleBufferCleanup(input.chatId,);

        controller.close();
      } catch (error) {
        const err = asError(error,);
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
          await failGeneration({ attemptId, error: asError(error,), db: database, },);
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
