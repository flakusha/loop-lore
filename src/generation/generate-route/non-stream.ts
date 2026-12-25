// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RunNonStreaming — non-streaming (JSON) generation path for
 * POST /api/generation/generate. Extracted from generate-route.ts
 * (pure refactor, no behavior change).
 *
 * BUG-generation-error-handling-gaps-detector-abort-void-promises:
 * - Telemetry `record()` and memory `extractAndStoreMemories()` void calls
 *   gain explicit `.catch(…)` so DB failures during these background tasks
 *   cannot surface as unhandled rejections.
 * - Empty `result.content` is rejected as an explicit error.
 *
 * Stop-and-respond interrupt (TASK-stop-and-respond-interrupt-semantics):
 * - Non-streaming responses are fully delivered before this function
 *   returns, so `deliveryConfirmed = true` is unconditionally set on
 *   the active generation and the billing/telemetry path is unchanged.
 * - On the cancellation branch (AbortError / cancelled finishReason),
 *   we mark `deliveryConfirmed = false` so any future billing query
 *   that walks the active generation's in-memory state still
 *   excludes undelivered output. (Today only stream-to-client emits
 *   telemetry, but this keeps non-stream symmetric for the rare
 *   race where the abort signal fires between response arrival and
 *   return.)
 */

import { CancelReason, } from "../../db/enums";
import { getLogger, } from "../../logger";
import { jsonError, jsonResponse, } from "../../routes/http-utils";
import { isTelemetryEnabled, record, } from "../../telemetry/service";
import { asError, } from "../../utils";
import { activeGenerations, failGeneration, } from "../cancellation-manager";
import { recoverXmlToolCalls, } from "../providers/xml-tool-call-fallback";
import { noteCachedInputTokens, noteCascadeAffinity, } from "../routing/router";
import { scheduledCallWithFailover, } from "../scheduler";
import { createToolLoopState, } from "./loop-state";
import { buildGenerationResult, storeGenerationResult, } from "./persist";
import { backgroundFailureLogger, type GenerateRouteOpts, NO_COMPRESSION, runPostDeliverySideEffects, } from "./shared";
import { buildToolCallAssistantMessage, } from "./stream-messages";
import { executeToolCalls, MAX_TOOL_ROUNDS, } from "./tool-execution";

/** Options for the non-streaming JSON delivery path. */
export type RunNonStreamingOpts = GenerateRouteOpts;

/**
 * @throws {Error}
 * @returns {Promise<Response>}
 */
export async function runNonStreaming({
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
}: RunNonStreamingOpts,): Promise<Response> {
  const log = getLogger().child({ module: "generate-route", },);
  try {
    const startedAt = Date.now();
    let { currentMessages, finalResponse, allToolResults, } = createToolLoopState(messages,);
    const turnState = { used: [] as string[], };
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      // Scheduler id: stable per attempt+round (manager rejects live
      // duplicates; each tool round is a distinct dispatch).
      const response = await scheduledCallWithFailover({
        id: `${attemptId}:round-${round}`,
        failoverList,
        req: {
          ...providerReq,
          messages: currentMessages,
        },
        scheduler,
      },);

      // XML tool-call fallback
      // (TASK-HARNESS-XML-TOOL-CALL-FALLBACK-PARSER-FOR-NON-OPENAI-FORMATS):
      // recover calls only when the provider-native parse produced none;
      // fails closed to the byte-identical response.
      const effective = recoverXmlToolCalls(response,);
      if (!effective.toolCalls || effective.toolCalls.length === 0) {
        finalResponse = effective;
        break;
      }

      currentMessages = [...currentMessages, buildToolCallAssistantMessage(effective.content, effective.toolCalls,),];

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

    const result = buildGenerationResult(
      finalResponse,
      finalResponse.finishReason === "cancelled",
      finalResponse.finishReason === "cancelled" ? CancelReason.UserCancel : undefined,
      Date.now() - startedAt,
    );

    // BUG-generation-error-handling-gaps: reject empty non-stream content.
    if (!result.content.trim() && finalResponse.finishReason !== "cancelled") {
      log.warn("Non-stream provider returned empty content — rejecting as empty response", {
        attemptId,
        finishReason: finalResponse.finishReason,
      },);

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
      targetMessageId: input.targetMessageId,
      layerTrace,
    },);
    // Tool results are persisted inline by executeToolCalls when ctx.db is
    // present (BUG-tool-call-result-no-frontend-rendering); no follow-up batch
    // persist needed here. The inline rows trace correlation through
    // `metadata.tool_call_id`; `parent_id` stays null because the assistant
    // message id only exists after `storeGenerationResult` lands.

    // Stop-and-respond: non-stream responses are fully delivered before
    // storeGenerationResult returns (no SSE transport to race). Mark
    // delivery confirmed so in-memory billing views exclude nothing.
    const active = activeGenerations.get(attemptId,);
    if (active) {
      active.deliveryConfirmed = true;
    }

    // Cache affinity producer (Slice 9 residual): the interactive path
    // records the same hints auto-gen post-store does — measured hit
    // first, then the 1-token cascade floor only when unmeasured.
    noteCachedInputTokens(providerName, modelId, result.tokenUsage.cachedInputTokens,);
    noteCascadeAffinity(providerName, modelId,);

    if (isTelemetryEnabled()) {
      // BUG-generation-error-handling-gaps: explicit .catch so DB outage
      // cannot become an unhandled rejection.
      void record(database, {
        eventType: "generation.completed",
        userId,
        chatId: input.chatId,
        data: {
          promptTokens: result.tokenUsage.promptTokens,
          completionTokens: result.tokenUsage.completionTokens,
          totalTokens: result.tokenUsage.totalTokens,
          latencyMs: Date.now() - startedAt,
          model: modelId,
          provider: providerName,
          finishReason: finalResponse.finishReason,
          deliveryConfirmed: true,
          compression: { ...compression, },
        },
      },).catch(backgroundFailureLogger(log, "Telemetry record failed",),);
    }

    runPostDeliverySideEffects({ database, input, messageId, cfg, userId, aiContent: result.content, log, },);

    return jsonResponse({
      ok: true,
      attemptId,
      messageId,
      content: result.content,
      thinking: result.thinking,
      tokenUsage: result.tokenUsage,
      finishReason: finalResponse.finishReason,
      // TASK-ctx-metrics: what budget enforcement + compaction removed.
      compression,
    },);
  } catch (error) {
    const errMsg = asError(error,).message;
    // Stop-and-respond: cancelled non-stream responses mark the attempt
    // as not-delivered so any in-flight billing view excludes the token
    // usage. The persisted row goes through failGeneration which already
    // records last_rendered_chunk_index on the attempt.
    const active = activeGenerations.get(attemptId,);
    if (active) { active.deliveryConfirmed = false; }
    try {
      await failGeneration({ attemptId, error: asError(error,), db: database, },);
    } catch (failErr) {
      log.warn("failGeneration threw", { attemptId, err: failErr, },);
    }

    return jsonError({ message: `Generation failed: ${errMsg}`, status: 500, },);
  }
}
