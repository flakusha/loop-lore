// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 285

/**
 * Auto-generation orchestration.
 *
 * `triggerAutoGeneration` assembles the generation pipeline from cohesive
 * sibling steps: actor resolution, LLM call, content hooks, message storage,
 * and post-store effects.
 */
import type { Kysely, } from "kysely";
import type { AsyncStore, } from "../../async/store";
import type { Config, } from "../../config/schema";
import { CancelReason, CancelSource, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { runImmersionGatePrecheck, } from "../../immersion";
import { getLogger, } from "../../logger";
import { parseAssistantTuning, } from "../assistant-tuning";
import { isGenerationHeld, } from "../global-hold";
import { layerTraceFromAssembly, } from "../quality";
import { callLlm, } from "./call-llm";
import { combineTrackingAbortSignal, } from "./cascade-pause-watcher";
import { checkNsfwEligibility, } from "./content-hooks";
import { checkAndPruneContext, } from "./context-pruning";
import { createDefaultDeps, type GenDeps, } from "./deps";
import { handleGenerationError, } from "./handle-generation-error";
import { postJobStatus, } from "./job-status-bridge";
import { applyPostStoreEffects, } from "./post-store";
import { prepareGeneration, } from "./prepare-generation";
import { resolveActor, } from "./resolve-actor";
import { resolveMode, } from "./resolve-mode";
import { storeMessage, } from "./store-message";

/** */
export interface AutoGenOpts {
  database: Kysely<DB>;
  config: Config;
  chatId: string;
  /** null for initial greeting (no parent message) */
  parentMessageId: string | null;
  /** The user who triggered generation (userId) — used to resolve provider keys */
  userId: string;
  /** The user's message text — used for group-chat turn selection */
  userMessage?: string;
  /**
   * Internal: current cascade depth (set by triggerGroupCascade).
   * When set, the actor to generate as is taken from _cascadeActorId
   * instead of calling selectNextGroupActor.
   */
  _cascadeDepth?: number;
  /**
   * Internal: specific actor ID to generate as (used during cascade).
   * When set, overrides the normal turn-selection logic.
   */
  _cascadeActorId?: string;
  /** Injectable dependencies — omit for production (uses real implementations). */
  deps?: Partial<GenDeps>;
  /** Request ID from HTTP middleware for traceability through the generation pipeline. */
  requestId?: string;
  /** Async request-result store — when set, emits progress/fail updates. */
  asyncStore?: AsyncStore;
  /** Caller-supplied abort signal, combined with the per-attempt signal (see cascade-pause-watcher). */
  abortSignal?: AbortSignal;
}

/**
 * Generate and store a single LLM response for a chat.
 *
 * When `parentMessageId` is non-null, full generation tracking is used
 * (streaming SSE, abort signals, attempt row in DB). When null (initial
 * greeting), generation runs directly without an attempt row to avoid
 * the NOT NULL FK constraint on `generation_attempts.parent_message_id`.
 * @param opts
 * @returns {Promise<void>}
 */
export async function triggerAutoGeneration(opts: AutoGenOpts,): Promise<void> {
  const { database, config, chatId, parentMessageId, userId, userMessage, } = opts;
  const cascadeDepth = opts._cascadeDepth ?? 0;
  const cascadeActorId = opts._cascadeActorId;
  const requestId = opts.requestId;
  const asyncStore = opts.asyncStore;
  const d = { ...createDefaultDeps(), ...opts.deps, };
  if (
    d.listProviders().length === 0 && !config.generation.defaultProvider &&
    config.generation.providers.openaiCompatible.length === 0
  ) { return; }

  const log = getLogger().child({ module: "auto-gen", requestId, },);
  log.debug("generation pipeline start", { chatId, parentMessageId, userId, cascadeDepth, },);

  // Global hold: refuse NEW generation starts (operator pause). No throw —
  // callers fire-and-forget this function.
  if (await isGenerationHeld(database,)) {
    log.info("generation paused globally, skipping auto-generation", { chatId, parentMessageId, },);
    await postJobStatus({
      database,
      chatId,
      userId,
      requestId,
      state: "failed",
      step: "paused",
    },);

    return;
  }

  // Emit a named progress step to the async store (when one is wired),
  // emitting progress updates for the status endpoint. Scoped by userId
  // so a client that guesses another user's requestId cannot push progress
  // on their row. BUG-bug-async-lifecycle-writes-request-results-unscoped-by-user.
  // The same step is journaled as an append-only job_status chat row
  // (TASK-harness-inflight-job-handles) — display-only, it never schedules
  // generation, so the pause/cascade gates stay authoritative.
  const emitProgress = async (step: string,): Promise<void> => {
    if (asyncStore && requestId) {
      asyncStore.progress(requestId, { userId, }, { progress: { step, }, },);
    }

    await postJobStatus({ database, chatId, userId, requestId, state: "in_progress", step, },);
  };

  let attemptId: string | undefined;
  let resolvedModel: string | undefined;
  let resolvedProviderName: string | undefined;
  // Path A latency scope: end-to-end pipeline latency (chat load/mode/actor/prune/hooks included); Path B starts at generation+tool-rounds, so cross-path comparisons mix scopes.
  const startedAtMs = Date.now();

  try {
    await emitProgress("preparing",);

    if (parentMessageId) {
      d.cancelGenerationByChat({
        db: database,
        chatId,
        reason: CancelReason.UserCancel,
        source: CancelSource.System,
        detail: "New auto-generation starting",
      },);
    }

    const chat = await database
      .selectFrom("chats",)
      .select(["type", "turn_strategy", "mode", "gm_config", "world_id", "streaming",],)
      .where("id", "=", chatId,)
      .executeTakeFirst();

    const mode = await resolveMode({
      d,
      database,
      config,
      chatId,
      parentMessageId,
      userId,
      chat,
      _cascadeActorId: cascadeActorId,
      _cascadeDepth: cascadeDepth,
    },);

    if (mode.handled) { return; }

    const actor = await resolveActor(database, {
      type: chat?.type,
      cascadeActorId,
      userMessage,
      config,
      chatId,
      userId,
    },);

    if (!actor) { return; }
    const { characterId, characterName, } = actor;
    let systemPromptOverride: string | undefined = mode.systemPromptOverride;

    // Pre-LLM NSFW eligibility precheck (BUG-f0683a8 / BUG-5232abe). Block
    // BEFORE spending tokens on generation for users who would be blocked
    // anyway. runContentHooks runs the same check post-LLM as defense-in-depth.
    const nsfwEligibility = await checkNsfwEligibility({
      database,
      config,
      actorId: characterId,
      userId,
      chatId,
    },);

    if (!nsfwEligibility.allowed) {
      log.info("auto-gen: blocked before generation by NSFW precheck", {
        chatId,
        actorId: characterId,
        userId,
        reason: nsfwEligibility.reason,
      },);

      return;
    }

    // Pre-LLM immersion-consistency gate (epic-immersion-consistency-gate,
    // WI-5): fictional-consistency only, independent from content policy.
    // soft-refuse/annotate inject refusal framing/hints into the GM/narration
    // prompt (systemPromptOverride); hard-block writes the OOC system notice
    // with the skip affordance and aborts generation.
    const immersion = await runImmersionGatePrecheck({
      db: database,
      chatId,
      actorId: characterId,
      actorName: characterName,
      worldId: chat?.world_id ?? null,
      gmConfig: chat?.gm_config ?? null,
      appConfig: config,
      content: userMessage,
      parentMessageId,
    },);

    if (immersion.action === "blocked") { return; }
    if (immersion.promptInjection) {
      systemPromptOverride = [systemPromptOverride, immersion.promptInjection,]
        .filter(Boolean,)
        .join("\n\n",);
    }

    // ── Context pruning (critical/imminent threshold) ───────
    // When the context window is critically full, prune low-value messages
    // before assembling the prompt. High-importance messages are promoted
    // to memory so their content survives removal.
    await checkAndPruneContext({
      database,
      chatId,
      requestId,
      recommendedContextTokens: config.prompt?.recommendedContextTokens,
    },);

    const prepared = await prepareGeneration({
      d,
      database,
      config,
      chatId,
      parentMessageId,
      userId,
      actorId: characterId,
      isGroupChat: chat?.type === "group",
      systemPromptOverride,
    },);

    const { resolved, prompt, } = prepared;
    resolvedModel = resolved.resolvedModel;
    resolvedProviderName = resolved.resolvedProviderName;
    const tracking = combineTrackingAbortSignal({ tracking: prepared.tracking, abortSignal: opts.abortSignal, },);
    if (parentMessageId && tracking) { attemptId = tracking.attemptId; }

    const actorName = characterName;
    const lastMsg = prompt.messages[prompt.messages.length - 1];

    log.info("LLM request", {
      model: resolved.resolvedModel,
      provider: resolved.resolvedProviderName,
      messageCount: prompt.messages.length,
      lastRole: lastMsg?.role,
      lastContentPreview: lastMsg?.content?.slice(0, 200,),
    },);

    await emitProgress("generating",);
    const llm = await callLlm({
      d,
      database,
      config,
      chatId,
      parentMessageId,
      userMessage,
      resolved,
      prompt,
      tracking,
      actorName,
      chatStreaming: chat?.streaming,
      assistantTuning: parseAssistantTuning(chat?.gm_config ?? null,),
      requestId,
    },);

    const hooks = await d.runContentHooks({
      database,
      config,
      chatId,
      actorId: characterId,
      userId,
      content: llm.content,
    },);

    if (!hooks.allowed) { return; }

    await emitProgress("storing",);
    const stored = await storeMessage({
      d,
      database,
      config,
      chatId,
      actorId: characterId,
      parentMessageId,
      content: llm.content,
      resolved,
      tokenUsage: llm.tokenUsage,
      dominantEmotion: hooks.dominantEmotion,
      thinking: llm.thinking,
      finishReason: llm.finishReason,
      ...(prompt.sections?.length
        ? { layerTrace: layerTraceFromAssembly(prompt.sections, prompt.compression,), }
        : {}),
      latencyMs: Date.now() - startedAtMs,
    },);

    log.debug("message stored", { messageId: stored.messageId, contentLength: llm.content.length, requestId, },);
    // BUG-regex-transform-runs-at-store-time-not-render-time: the store
    // path no longer applies transforms (they run at render-time in
    // routes/messages/read.ts). `stored.transformed` is therefore always
    // false here; record it explicitly so the flag has a consumer and
    // log consumers can detect a regression where a future caller
    // reintroduces store-time transforms.
    if (stored.transformed) {
      log.warn("unexpected store-time transform applied", { messageId: stored.messageId, requestId, },);
    }

    await applyPostStoreEffects({
      d,
      database,
      config,
      chatId,
      userId,
      actorId: hooks.actorId ?? characterId,
      actorName,
      characterId,
      messageId: stored.messageId,
      content: llm.content,
      thinking: llm.thinking,
      tokenUsage: llm.tokenUsage,
      finishReason: llm.finishReason,
      moodShiftDelta: hooks.moodShiftDelta,
      worldId: chat?.world_id,
      attemptId,
      startedAtMs,
      resolvedModel: resolved.resolvedModel,
      resolvedProviderName: resolved.resolvedProviderName,
      isGroupChat: chat?.type === "group",
      cascadeDepth,
      deps: opts.deps,
    },);

    // Terminal journal row (TASK-harness-inflight-job-handles): carries the
    // harness turnId (attempt id) so `.harness/executions.jsonl` lines join
    // to chat rows via metadata.
    await postJobStatus({ database, chatId, userId, requestId, state: "complete", turnId: attemptId, },);
  } catch (error) {
    if (asyncStore && requestId) {
      // Scope by userId — see BUG-bug-async-lifecycle-writes-request-results-unscoped-by-user.
      asyncStore.fail(requestId, { userId, }, String(error,),);
    }

    // Failure journal row; attemptId is undefined when the pipeline failed
    // before an attempt was minted — the row then carries no turnId.
    await postJobStatus({ database, chatId, userId, requestId, state: "failed", turnId: attemptId, },);

    await handleGenerationError(error, database, d, chatId, userId, attemptId, {
      model: resolvedModel,
      provider: resolvedProviderName,
    },);
  }
}
