// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { detectHallucinations, } from "../../chat";
import { estimateTokens, } from "../../chat/token-utils";
import type { GmGuidance, } from "../../chat/types/config";
import { GameMasterType, } from "../../db/enums";
import { getNonprogrammingTosAcks, } from "../../integrations/harness/admin-settings";
import { getLogger, } from "../../logger";
import { resolveSystemPrompt, } from "../../prompts";
import { type GameMasterConfig, GameMasterService, } from "../../story";
import type { GenerateTextFn, } from "../../story/game-master";
import { jsonParseOr, } from "../../utils";
import { assertPinnedAdmissible, parseChatPin, } from "../routing/pool";
import { runWithCascadeLock, } from "./cascade-lock";
import { resolveChatKnownEntityNames, } from "./resolve-known-names";
import type { StoryModeOpts, } from "./story-mode-opts";
import { storeStoryResponse, } from "./story-store";
export type { StoryModeOpts, };

/**
 * Story mode generation using GameMasterService for full GM orchestration.
 *
 * Uses the GM service for:
 * - Turn selection (TurnManager)
 * - GM decision (LLM prompt + turn prompt generation)
 * - Quality evaluation
 * - World event extraction and application
 * - Quest tracking
 * - Escalation/regeneration handling
 *
 * Stores the AI's `response` text (the assistant message the user should see),
 * NOT the LLM-bound `prompt` text — see BUG-story-mode-prompt-stored-as-content.
 * @param opts
 * @returns {Promise<void>}
 */
export async function triggerStoryModeGeneration(opts: StoryModeOpts,): Promise<void> {
  const { database, config, chatId, parentMessageId, userId, gmConfig, worldId, deps, } = opts;
  const log = getLogger().child({ module: "auto-gen-story", },);

  // Parse GM config from chat record. The chat's `gm_config` column stores the
  // chat-level `GmConfig` (assistantRole / visualNovel / storyMode / gmGuidance)
  // — a different shape from the story-domain `GameMasterConfig`. Extract the
  // human-GM guidance and derive a `GameMasterConfig` for the service.
  const gmConfigRaw = gmConfig ? jsonParseOr<Record<string, unknown> | null>(gmConfig, null,) : null;
  if (!gmConfigRaw) {
    // Story-mode chat with no GM config: don't silently skip generation (the
    // caller is fire-and-forget — a return here leaves the user's message with
    // no reply and no surfaced error). Synthesize a minimal config so
    // GameMasterService falls back to LLM mode with defaults. Operators still
    // see the missing-config signal via the warn below.
    log.warn("Story mode chat has no valid GM config — synthesizing default LLM config", { chatId, },);
  }

  const gmGuidance = gmConfigRaw?.gmGuidance as GmGuidance | undefined;
  const gameMasterConfig: GameMasterConfig = {
    type: (gmConfigRaw?.type as GameMasterType | undefined) ?? GameMasterType.Llm,
    ...(gmConfigRaw?.llmConfig
      ? { llmConfig: gmConfigRaw.llmConfig as GameMasterConfig["llmConfig"], }
      : {}),
    ...(gmConfigRaw?.actorModels
      ? { actorModels: gmConfigRaw.actorModels as GameMasterConfig["actorModels"], }
      : {}),
    ...(gmConfigRaw?.humanGM ? { humanGM: gmConfigRaw.humanGM as GameMasterConfig["humanGM"], } : {}),
    ...(typeof gmConfigRaw?.escalationThreshold === "number"
      ? { escalationThreshold: gmConfigRaw.escalationThreshold, }
      : {}),
  };

  // Resolve the chat's default provider once, to seed the metadata stored on
  // the generated message when no per-actor override is applied (e.g. Human
  // mode, or an actor with no actorModels entry).
  // Story pin precedence (Slice 10): GM llmConfig / actorModels (already
  // resolved into generateText params by the GM service) beat the
  // per-chat pin (`gm_config` provider/model); an actor with no
  // actorModels entry and no llmConfig uses the chat pin.
  const chatPin = parseChatPin(gmConfigRaw,);
  const defaultResolved = await deps.resolveProvider({
    userId,
    config,
    db: database,
    provider: chatPin.provider,
    model: chatPin.model,
  },);

  let usedProviderName = defaultResolved.resolvedProviderName;
  let usedModel = defaultResolved.resolvedModel;

  // Create generateText callback that calls the provider. The GM service may
  // request a per-actor provider/model (params.provider / params.model sourced
  // from GameMasterConfig.actorModels); resolve that provider per-call so each
  // actor generates through its own LLM provider rather than the chat default.
  const generateText: GenerateTextFn = async (params,) => {
    const callResolved = await deps.resolveProvider({
      userId,
      config,
      db: database,
      provider: params.provider || chatPin.provider,
      model: params.model || chatPin.model,
    },);

    usedProviderName = callResolved.resolvedProviderName;
    usedModel = callResolved.resolvedModel;

    // Pinned ToS assert (Slice 5 residual): story pins (actorModels /
    // GM llmConfig via params, else the per-chat pin) are hard pins — a
    // coding-plan-restricted provider without the admin non-programming
    // ack fails this turn visibly instead of silently dispatching (and
    // never substitutes another provider). Unpinned story dispatch is
    // unchanged.
    const pinInForce = Boolean(params.provider || params.model || chatPin.provider || chatPin.model,);
    if (pinInForce) {
      assertPinnedAdmissible(callResolved.resolvedProviderName, config, getNonprogrammingTosAcks(), [
        "roleplay",
      ],);
    }

    const response = await callResolved.provider.complete({
      model: callResolved.resolvedModel,
      messages: params.messages,
      apiKey: callResolved.resolvedApiKey,
      params: {
        temperature: params.temperature ?? 0.9,
        maxTokens: params.maxTokens ?? 2048,
      },
    },);

    return response.content;
  };

  // Create GameMasterService
  const gm = new GameMasterService({
    db: database,
    chatId,
    gmConfig: gameMasterConfig,
    gmGuidance,
    generateText,
    systemPromptDefault: resolveSystemPrompt(config.templates.llm, "gm",),
    appConfig: config,
  },);

  await gm.initialize();

  // Execute turn — calls generateText internally to get GM decision.
  // The story path's GenerateTextFn returns text only (no provider usage
  // or finish reason flows through the GM service), so latency is timed
  // here and token counts are estimated from the raw response text.
  const turnStartedAt = Date.now();
  // Cascade re-entry: speak as the cascade-selected actor instead of running
  // turn selection again (the cascade already advanced the turn state when it
  // picked this actor — selecting again would ping-pong back to the previous
  // speaker). Mirrors the battle path honoring `_cascadeActorId`.
  const turnResult = await gm.executeTurn(opts._cascadeActorId,);
  const turnLatencyMs = Date.now() - turnStartedAt;

  // In Human GM mode `turnResult.response` is null — there is no AI reply
  // to store. The GM IS the user and posts via the chat input directly,
  // so we must NOT auto-store a message (otherwise the user sees their
  // own GM prompt echoed back as the AI's reply — see
  // BUG-story-mode-prompt-stored-as-content). An empty-string response
  // is also skipped: there is no assistant message worth persisting.
  if (!turnResult.response) {
    log.info(
      "story-mode: Human GM turn produced no response — skipping auto-store",
      { chatId, turnId: turnResult.turnId, actorId: turnResult.actorId, },
    );

    return;
  }

  // Check generated content against known world entities before storing.
  // Hallucination detection runs on the AI response (`turnResult.response`),
  // not the prompt we sent to the LLM.
  // BUG-hallucination-guard-isKnownEntity-stubs-unused — thread
  // chat-scoped known entity names (participants + current location)
  // through knownEntityNames so participants are not false-flagged.
  const knownEntityNames = await resolveChatKnownEntityNames(database, chatId,);
  const hallucinationAnalysis = await detectHallucinations({
    db: database,
    text: turnResult.response,
    worldId: worldId ?? undefined,
    knownEntityNames,
  },);

  if (hallucinationAnalysis.detected) {
    log.warn("Hallucination detected in story mode generation", {
      chatId,
      turnId: turnResult.turnId,
      score: hallucinationAnalysis.score,
      flags: Array.from(hallucinationAnalysis.flags, (f,) => ({
        entity: f.entityName,
        type: f.entityType,
        confidence: f.confidence,
      }),),
    },);
  }

  // Persist the response (encrypt + content-hook gate + swipe + insert).
  // A null return means the content hooks blocked the turn — acceptResponse
  // and the completion log are skipped exactly as before.
  const stored = await storeStoryResponse({
    database,
    config,
    chatId,
    userId,
    parentMessageId,
    actorId: turnResult.actorId,
    response: turnResult.response,
    usedModel,
    usedProviderName,
    completionTokens: estimateTokens(turnResult.response,),
    // The GM boundary returns text only — no provider finish reason exists.
    finishReason: "stop",
    latencyMs: turnLatencyMs,
    deps,
    log,
  },);

  if (!stored) { return; }
  const messageId = stored.messageId;

  // Accept the AI's RESPONSE (not the prompt) through the GM pipeline.
  // acceptResponse(turnId, response) records quality evaluation, world
  // events, etc. against the actual assistant message.
  await gm.acceptResponse(turnResult.turnId, turnResult.response,);

  // Multi-assistant story cascade: the story path diverts before
  // applyPostStoreEffects, so the group cascade never fires for story
  // chats. Advance from depth 0 here; triggerGroupCascade enforces
  // the chat max_turns/auto_advance caps and stops on a single
  // participant. Awaited so multi-assistant rows settle
  // deterministically in tests.
  try {
    const chatRow = await database
      .selectFrom("chats",)
      .select(["type", "max_turns", "auto_advance",],)
      .where("id", "=", chatId,)
      .executeTakeFirst();

    const maxTurns = chatRow?.max_turns ?? 0;
    const autoAdvance = (chatRow?.auto_advance ?? 0) > 0;
    if (chatRow?.type === "group" && (autoAdvance || maxTurns > 1)) {
      // Single-assistant (or user-only) groups have nobody to cascade to —
      // resolveNextCascadeActor would stop on its own, but skip the depth
      // bookkeeping entirely when fewer than two AI participants qualify.
      const aiParticipants = await database
        .selectFrom("chat_participants",)
        .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
        .select("actors.id",)
        .where("chat_participants.chat_id", "=", chatId,)
        .where("actors.actor_type", "!=", "user",)
        .where("actors.agent_type", "!=", "none",)
        .execute();

      if (aiParticipants.length >= 2) {
        const cascadeContent = turnResult.response;
        // R32 single-flight cascade lock (D10 in-process per-chat map):
        // top-level triggers (depth 0) acquire; recursive triggers run
        // inside the active chain.
        const cascadeDepth = opts._cascadeDepth ?? 0;
        await runWithCascadeLock({
          chatId,
          depth: cascadeDepth,
          fn: async () => {
            const { triggerGroupCascade, } = await import("./group-cascade");
            await triggerGroupCascade({
              database,
              config,
              chatId,
              userId,
              aiContent: cascadeContent,
              previousActorId: turnResult.actorId,
              depth: cascadeDepth,
              deps,
            },);
          },
        },);
      }
    }
  } catch (error) {
    log.warn("story-mode: cascade failed (non-fatal)", {
      chatId,
      err: error instanceof Error ? error.message : String(error,),
    },);
  }

  log.info("Story mode generation complete", {
    chatId,
    turnId: turnResult.turnId,
    messageId,
    actorId: turnResult.actorId,
    turnNumber: turnResult.turnNumber,
    accepted: true,
  },);
}
