// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 321
/**
 * Generation Route — POST /api/generation/generate — handler orchestrator.
 *
 * Pipeline: validate → resolve provider → buildPrompt → track → build provider
 * request → dispatch to non-streaming (JSON) or streaming (SSE).
 *
 * Extracted from generate-route.ts (pure refactor, no behavior change).
 * Request validation + chat-access authorization live in ./validate.ts;
 * stream-flag + sampling-param resolution lives in ./resolve-options.ts.
 */

import type { Kysely, } from "kysely";
import type { CompressionMetadata, } from "../../assistant/prompt/types";
import { resolveEffortOverride, } from "../../aux-pipeline/effort-classifier";
import { loadConfig, } from "../../config/load";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { errorMessage, HttpStatus, jsonError, jsonResponse, } from "../../routes/http-utils";
import {
  completeGeneration,
  failGeneration,
  hasGenerationWithIdempotencyKey,
  IdempotencyKeyConflictError,
  startGenerationTracking,
} from "../cancellation-manager";
import { ConcurrencyLimitError, concurrencyRejection, resolveLimitsPolicy, } from "../flow-control";
import { applyChatFormat, } from "../generate-format";
import { clampMaxTokens, MAX_OUTPUT_TOKENS_CEILING, } from "../max-tokens";
import { harnessContext, } from "../providers/harness-context";
import {
  buildFailoverList,
  resolveProvider,
} from "../providers/registry";
import type { ResolvedProvider, } from "../providers/registry";
import { layerTraceFromAssembly, } from "../quality";
import { getQuotaEngine, QuotaExceededError, } from "../quota-engine";
import { callWithResource, } from "../resource-provider";
import { estimateTokensForPrompt, INTERACTIVE_TURN, type TaskSignal, } from "../routing/task-signal";
import { appendStylePrompt, buildStylePrompt, } from "../smart-regen";
import type { GenerationMessage, } from "../types";
import { buildPrompt, } from "./build-prompt";
import { runNonStreaming, } from "./non-stream";
import { buildProviderRequest, } from "./provider-request";
import { resolveGenerateTarget, resolveOptions, } from "./resolve-options";
import { streamToClient, } from "./stream-to-client";
import type { GenerateRequest, } from "./types";
import { validateGenerateRequest, } from "./validate";
/**
 * POST /api/generation/generate
 *
 * Assembles prompt, resolves provider, calls LLM, stores message.
 * @param userId  Authenticated user ID for BYO key resolution (optional).
 */
export interface HandleGenerateOpts {
  body: unknown;
  database: Kysely<DB>;
  config?: Config;
  userId?: string;
  userRole?: string | null;
  /** Client IP for the per-IP request-rate fallback (per-user key wins). */
  clientIp?: string;
}

/**
 * @param root0
 * @param root0.body
 * @param root0.database
 * @param root0.config
 * @param root0.userId
 * @param root0.userRole
 * @throws {Error}
 * @returns {Promise<Response>}
 */
export async function handleGenerate({
  body,
  database,
  config: _config,
  userId,
  userRole,
  clientIp,
}: HandleGenerateOpts,): Promise<Response> {
  const cfg = _config ?? loadConfig();
  const input = body as GenerateRequest;

  const rejected = await validateGenerateRequest({ input, database, userId, userRole, config: cfg, clientIp, },);
  if (rejected !== null) { return rejected; }

  // Idempotency guard (DB pre-check) runs before BOTH dispatch paths; the
  // in-memory TOCTOU backstop lives in startGenerationTracking.
  // Any prior row with this key — in-flight OR terminal — conflicts: a
  // retry after a lost response must not re-run (and re-bill) the call.
  if (await hasGenerationWithIdempotencyKey(database, input.idempotencyKey,)) {
    return jsonError({ message: "A generation with this idempotencyKey was already submitted", status: 409, },);
  }

  // Resolved once here so both dispatch paths re-check the caps
  // synchronously at claim time in startGenerationTracking (validate's
  // early gate is stale by the time the slot is claimed).
  const limits = resolveLimitsPolicy(cfg,);

  // ── Provisioned-resource path ───────────────────────
  // Quota is enforced pre-provider-call through the resource facade;
  // QuotaExceededError maps to 429 (same shape as other rate limits here).
  // The facade owns provider resolution + failover; the 20/min governance
  // guard already ran in validate, so this branch skips prompt assembly and
  // ships the request straight through the provisioned resource.
  if (input.resourceId !== undefined) {
    const resourceId = input.resourceId;
    const model = input.modelId ?? cfg.generation.defaultModels[cfg.generation.defaultProvider] ??
      cfg.generation.defaultProvider;

    // The normal path claims its slot after prompt assembly (with fully
    // resolved options); the resource path has no provider resolution, so it
    // claims here with the request fields the tracker actually consumes.
    let attemptId: string;
    try {
      ({ attemptId, } = await startGenerationTracking({
        options: {
          chatId: input.chatId,
          parentMessageId: input.parentMessageId,
          actorId: input.actorId,
          modelId: model,
          provider: cfg.generation.defaultProvider,
          prompt: input.prompt ?? [],
          maxTokens: clampMaxTokens(input.maxTokens, MAX_OUTPUT_TOKENS_CEILING,),
          stream: false,
          idempotencyKey: input.idempotencyKey,
          repetitionDetection: input.repetitionDetection,
          policyDetection: input.policyDetection,
          responseLimit: input.responseLimit,
        },
        db: database,
        limits,
        userId,
      },));
    } catch (err) {
      if (err instanceof IdempotencyKeyConflictError) {
        return jsonError({ message: "A generation with this idempotencyKey is already in flight", status: 409, },);
      }

      if (err instanceof ConcurrencyLimitError) {
        return concurrencyRejection(err.scope, err.limit,);
      }

      throw err;
    }

    try {
      const provisioned = await callWithResource(
        resourceId,
        {
          model,
          messages: input.prompt ?? [],
          // Bounded at the trust boundary; the facade narrows it further to
          // the model output ceiling once the provider is resolved.
          params: { maxTokens: clampMaxTokens(input.maxTokens, MAX_OUTPUT_TOKENS_CEILING,), },
        },
        { db: database, config: cfg, userId, quota: getQuotaEngine(), },
      );

      await completeGeneration({
        attemptId,
        result: {
          content: provisioned.content,
          tokenUsage: provisioned.usage,
          generationTimeMs: 0,
          cancelled: false,
          finishReason: provisioned.finishReason,
        },
        db: database,
      },);

      return jsonResponse({ ok: true, content: provisioned.content, usage: provisioned.usage, },);
    } catch (error) {
      // Release the in-memory slot and the attempt row on every failure path,
      // including quota rejection and provider resolution errors.
      await failGeneration({
        attemptId,
        error: error instanceof Error ? error : new Error(String(error,),),
        db: database,
      },);

      if (error instanceof QuotaExceededError) {
        return jsonError({ message: error.message, status: HttpStatus.TooManyRequests, },);
      }

      return jsonError({
        message: `Provider resolution failed: ${errorMessage(error,)}`,
        status: 422,
      },);
    }
  }

  // ── Resolve provider + model ──────────────────────────
  // Strict-select precedence (Slice 5): per-turn explicit > per-chat pin >
  // admin role chain (DB override > config role > ranking > default).
  // `generation.autorouteScenario` is the ranking switch inside the role chain.
  const target = await resolveGenerateTarget({ input, cfg, database, },);

  let resolved: ResolvedProvider;
  try {
    resolved = await resolveProvider({
      provider: target.provider,
      model: target.model,
      userId,
      config: cfg,
      db: database,
      pinned: target.pinned,
    },);
  } catch (error) {
    return jsonError({ message: `Provider resolution failed: ${errorMessage(error,)}`, status: 422, },);
  }

  // ── Resolve group participants (manual route) ─────────────────
  // Same wiring as prepare-generation.ts: the chat_participants table is
  // joined with actors to filter out users (actor_type='user'), and the
  // generating actor itself is excluded so the actor doesn't get its own
  // card injected as a participant. The result enables the
  // `groupParticipantsSection` of the prompt assembler (which is gated on
  // `params.groupParticipantIds.length > 0`).
  const participantRows = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select("chat_participants.actor_id",)
    .where("chat_participants.chat_id", "=", input.chatId,)
    .where("actors.actor_type", "<>", "user",)
    .where("chat_participants.actor_id", "<>", input.actorId,)
    .execute();

  const groupParticipantIds = participantRows.map((row,) => row.actor_id);

  // ── Assemble prompt ───────────────────────────────────

  let messages: GenerationMessage[];
  let systemPrompt: string | undefined;
  let compression: CompressionMetadata;
  let layerTrace: ReturnType<typeof layerTraceFromAssembly> | undefined;
  let responseLengthMaxTokens: number | undefined;
  try {
    const built = await buildPrompt({
      input,
      database,
      resolvedModel: resolved.resolvedModel,
      resolvedProviderName: resolved.resolvedProviderName,
      cfg,
      userId,
      groupParticipantIds,
    },);

    messages = built.messages;
    systemPrompt = built.systemPrompt;
    compression = built.compression;
    responseLengthMaxTokens = built.responseLengthMaxTokens;
    layerTrace = built.sections.length
      ? layerTraceFromAssembly(built.sections, compression,)
      : undefined;
  } catch (error) {
    return jsonError({ message: `Prompt assembly failed: ${errorMessage(error,)}`, status: 422, },);
  }

  // Smart-regen style steering (BUG-smart-regen-style-not-threaded-through):
  // the validated style instruction is appended to the system message so the
  // LLM payload carries it — the standalone `systemPrompt` string is only
  // tracking metadata and never reaches the provider.
  const stylePrompt = buildStylePrompt(input.regenStyle ?? null,);
  if (stylePrompt !== null) {
    messages = appendStylePrompt(messages, stylePrompt,);
    systemPrompt = systemPrompt === undefined ? stylePrompt : `${systemPrompt}\n\n${stylePrompt}`;
  }

  const chatFormat = cfg.templates?.llm?.chatFormats?.[input.format ?? ""];
  if (chatFormat !== undefined) { messages = applyChatFormat(messages, chatFormat,); }

  // Failover list after prompt assembly: pinned ⇒ single candidate, no
  // rescue; unpinned ⇒ ToS pool filter truncates the chain at the
  // restricted boundary before ranking. A named pool/pin error fails the
  // turn cleanly as 422.
  // D5 prognosis estimate over the ASSEMBLED messages (system + history +
  // lore sections as dispatched, incl. style/chat-format transforms;
  // ceil(chars/4)): candidates whose remaining cap headroom is below it
  // drop before ranking. Still an estimate — provider 429-fold remains
  // the backstop.
  const turnSignal: TaskSignal = {
    ...INTERACTIVE_TURN,
    requiresCapabilities: ["text",],
    estimatedTokens: estimateTokensForPrompt(messages,),
  };

  let failoverList: { name: string; provider: ResolvedProvider["provider"] }[];
  try {
    failoverList = buildFailoverList(resolved.resolvedProviderName, cfg, turnSignal, { pinned: target.pinned, },);
  } catch (error) {
    return jsonError({ message: errorMessage(error,), status: 422, },);
  }

  const { genOptions, temperature, maxTokens, resolvedStream, } = await resolveOptions({
    input,
    database,
    cfg,
    resolved,
    messages,
    systemPrompt,
    responseLengthMaxTokens,
  },);

  // In-memory TOCTOU backstop; the DB pre-check ran before either dispatch path.
  let attemptId: string, abortSignal: AbortSignal;
  try {
    ({ attemptId, abortSignal, } = await startGenerationTracking({
      options: genOptions,
      db: database,
      limits,
      userId,
    },));
  } catch (err) {
    if (err instanceof IdempotencyKeyConflictError) {
      return jsonError({ message: "A generation with this idempotencyKey is already in flight", status: 409, },);
    }

    if (err instanceof ConcurrencyLimitError) {
      return concurrencyRejection(err.scope, err.limit,);
    }

    throw err;
  }

  // ── Zero-shot effort classification (flag-gated, default off) ──
  // With the flag off this resolves null without any decision call and the
  // provider request is byte-identical to the ungated path.
  // Post-claim prep: any throw here must free the attempt slot (mirror
  // the resource path) instead of leaking it for the process lifetime.
  let effortOverride: Awaited<ReturnType<typeof resolveEffortOverride>>;
  let providerReq: Awaited<ReturnType<typeof buildProviderRequest>>;
  try {
    effortOverride = cfg.generation?.effortClassifier?.enabled === true
      ? await resolveEffortOverride({ config: cfg, messages, maxTokens, requestedEffort: input.reasoningEffort, },)
      : null;

    // ── Build provider request ────────────────────────────
    providerReq = await buildProviderRequest({
      input: {
        ...input,
        temperature,
        maxTokens,
        ...(effortOverride === null ? {} : {
          reasoningEffort: effortOverride.reasoningEffort,
          reasoningBudget: effortOverride.reasoningBudget,
        }),
      },
      resolved,
      messages,
      database,
      abortSignal,
      stream: resolvedStream,
    },);
  } catch (error) {
    await failGeneration({
      attemptId,
      error: error instanceof Error ? error : new Error(String(error,),),
      db: database,
    },);

    return jsonError({ message: `Provider request preparation failed: ${errorMessage(error,)}`, status: 422, },);
  }

  // The exec-log context is built ONCE per request and spread into every tool
  // round's provider call, so stamping it with the attempt id here is what
  // makes all of a turn's exec-log lines land on one `turn_id`.
  const providerReqWithHarness = {
    ...providerReq,
    harness: harnessContext({ taskType: turnSignal.taskType, task: "generate-route", turnId: attemptId, },),
  };

  // ── Dispatch ──────────────────────────────────────────

  if (!resolvedStream) {
    return runNonStreaming({
      input,
      database,
      messages,
      cfg,
      userId,
      attemptId,
      modelId: resolved.resolvedModel,
      providerName: resolved.resolvedProviderName,
      providerReq: providerReqWithHarness,
      failoverList,
      compression,
      layerTrace,
    },);
  }

  return streamToClient({
    input,
    database,
    messages,
    cfg,
    userId,
    attemptId,
    modelId: resolved.resolvedModel,
    providerName: resolved.resolvedProviderName,
    providerReq: providerReqWithHarness,
    failoverList,
    compression,
    layerTrace,
  },);
}
