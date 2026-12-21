// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/prompt-assembler.ts
//
// Prompt assembly orchestrator. Fetches the actor/chat projections, then runs
// the ordered section builders from ./prompt/registry, applies the token
// budget, and returns the assembled prompt. See
// docs/frontend/chat/prompt-creation.md for section ordering rationale.

// size-allow: 352
import type { Kysely, } from "kysely";
import { getContextWindowForModel, } from "../admin/model-capabilities";
import { MoodService, } from "../characters/services/mood-service";
import { resolveOutputStyle, } from "../chat/output-style";
import type { OutputStylePreset, } from "../chat/output-style";
import {
  buildLengthConfig,
  isValidPreset,
  type ResponseLengthConfig,
} from "../chat/response-length";
import type { GmConfig, } from "../chat/types/config";
import { ChatMode, } from "../db/enums";
import type { DB, } from "../db/schema";
import { defaultTokenCount, isUsableContextBudget, resolveContextBudget, } from "../generation/context-window-config";
import type { GenerationMessage, } from "../generation/gen-types-options";
import { getLogger, } from "../logger";
import { applyBudgetDrops, reorderPromptMessages, trimHistoryToBudget, } from "./prompt-budget";
import { withResolvedOutfit, } from "./prompt-outfit";
import { withResolvedPersonality, } from "./prompt-personality";
import { loadUserPromptPreferences, } from "./prompt-user-preferences";
import { parseJsonOr, } from "./prompt-utils";
import { createAssemblyGate, } from "./prompt/carriage-isolation";
import { PROMPT_SECTIONS, } from "./prompt/registry";
import { isCarriageEnabled, } from "./prompt/sections/carriage";
import { cacheBandForSection, } from "./prompt/types";
import type {
  AssembleActor,
  AssembleChat,
  AssembleContext,
  AssembledPrompt,
  CompressionMetadata,
  PromptParams,
  PromptSectionReport,
} from "./prompt/types";

import { appendPluginPromptFallback, } from "./prompt/sections/plugin-prompt";
import { assembleWithTemplate, } from "./prompt/template-render";
export type { AssembledPrompt, PromptParams, PromptSectionReport, } from "./prompt/types";

/** */
export class PromptAssembler {
  /**
   * @param db
   */
  constructor(private readonly db: Kysely<DB>,) {}

  /**
   * @param params - assistant prompt inputs (chat, message, history, rules, …)
   * @returns the assembled `AssembledPrompt` ready for the LLM call.
   */
  async assemble(params: PromptParams,): Promise<AssembledPrompt> {
    const { actor, chat, } = await this.loadProjections(params,);
    const { ctx, resolvedResponseLength, } = await this.buildAssembleContext(params, actor, chat,);

    // FEAT-065-LLM: a prompt-template override (chat column > actor
    // settings) replaces the hardcoded section ordering when it resolves to
    // an LLM template (preset or owner-owned row); otherwise fall through
    // to the hardcoded sections.
    const templateOverrideId = chat.prompt_template_id ?? actorSettingsTemplateId(actor.settings,);
    if (templateOverrideId) {
      const fromTemplate = await assembleWithTemplate(this.db, ctx, templateOverrideId, params.userId ?? "",);
      // Funnel-lite: a template that never references {{pluginPrompt}} must
      // not silently skip every interceptor.
      if (fromTemplate) { return appendPluginPromptFallback(ctx, fromTemplate,); }
    }

    const sections: PromptSectionReport[] = [];
    const messages: GenerationMessage[] = [];
    let systemPrompt: string | undefined;

    for (const section of PROMPT_SECTIONS) {
      if (!section.enabled(ctx,)) { continue; }
      const built = await section.build(ctx,);
      for (const msg of built) {
        const tokens = defaultTokenCount(msg.content,);
        sections.push({ name: section.name, chars: msg.content.length, tokens, dropped: false, },);
        messages.push({ ...msg, cacheBand: cacheBandForSection(section.name,), },);
        if (systemPrompt === undefined && section.name === "system") { systemPrompt = msg.content; }
      }
    }

    let totalTokens = 0;
    for (const s of sections) { if (!s.dropped) { totalTokens += s.tokens; } }

    const drops = applyBudgetDrops(sections, ctx.tokenBudget, totalTokens,);
    // Rank-0 sections are immune to the drop pass, so a long chat history can
    // still exceed the budget; trim its oldest turns before reporting.
    const trimmed = trimHistoryToBudget(messages, sections, drops.totalTokens, ctx.tokenBudget,);
    const compression: CompressionMetadata = {
      ...drops,
      droppedTokens: drops.droppedTokens + trimmed.droppedTokens,
      droppedSections: [...drops.droppedSections, ...trimmed.droppedSections,],
      compacted: false,
      compactedTokens: 0,
      ...(trimmed.totalTokens > ctx.tokenBudget
        ? { overBudgetTokens: trimmed.totalTokens - ctx.tokenBudget, }
        : {}),
    };

    totalTokens = trimmed.totalTokens;

    const finalMessages = reorderPromptMessages(messages, sections,);

    return {
      messages: finalMessages,
      systemPrompt,
      tokenCount: totalTokens,
      tokenBudget: ctx.tokenBudget,
      sections,
      responseLength: resolvedResponseLength,
      compression,
      // Debug `?` provenance — only when the gate ran.
      ...(ctx.injectables ? { injectables: ctx.injectables.report(), } : {}),
      // Lore scan trace — only when lore rows were scanned.
      ...(ctx.loreTrace?.length ? { loreTrace: ctx.loreTrace, } : {}),
    };
  }

  /**
   * Assemble via an explicit template override (FEAT-065-LLM public entry).
   *
   * Unlike `assemble()` (chat column > actor settings auto-resolution),
   * this path takes the template id directly from the caller.
   * @param params - prompt params carrying actorId/chatId
   * @param templateId - Template or preset id to assemble from
   * @param userId - Requesting user (row ownership enforced)
   * @returns The assembled prompt, or null when the id does not resolve to
   *   an LLM template owned by `userId`.
   */
  async assembleWithTemplateOverride(
    params: PromptParams,
    templateId: string,
    userId: string,
  ): Promise<AssembledPrompt | null> {
    const { actor, chat, } = await this.loadProjections(params,);
    const { ctx, } = await this.buildAssembleContext(params, actor, chat,);
    return assembleWithTemplate(this.db, ctx, templateId, userId,);
  }

  /**
   * Load actor + chat projections for assembly.
   * @param params - prompt params carrying actorId/chatId
   * @returns the assembled actor and chat rows
   * @throws {unknown} rethrows the actor or chat lookup failure instead of assembling from half a projection
   */
  private async loadProjections(params: PromptParams,): Promise<{ actor: AssembleActor; chat: AssembleChat }> {
    const projectionResults = await Promise.allSettled([
      this.db
        .selectFrom("actors",)
        .select([
          "id",
          "actor_type",
          "display_name",
          "system_prompt",
          "import_spec",
          "description",
          "personality",
          "appearance",
          "default_outfit",
          "scenario",
          "post_history_instructions",
          "mes_example",
          "agent_role",
          "settings",
        ],)
        .where("id", "=", params.actorId,)
        .executeTakeFirstOrThrow(),
      this.db
        .selectFrom("chats",)
        .select([
          "id",
          "mode",
          "world_id",
          "timeline_id",
          "current_location_id",
          "timeline_id",
          "prompt_override",
          "author_note",
          "output_style_preset",
          "gm_config",
          "response_length_preset",
          "response_length_custom",
          "custom_instructions",
          "prompt_template_id",
          "purpose",
          "context_max_tokens",
        ],)
        .where("id", "=", params.chatId,)
        .executeTakeFirstOrThrow(),
    ],);

    const actorResult = projectionResults[0];
    const chatResult = projectionResults[1];
    if (actorResult.status === "rejected") { throw actorResult.reason; }
    if (chatResult.status === "rejected") { throw chatResult.reason; }
    return {
      actor: { ...actorResult.value, type: actorResult.value.actor_type, },
      chat: chatResult.value,
    };
  }

  /**
   * Build the assemble context (output style + response length cascade).
   * @param params - prompt params
   * @param actor - loaded actor projection
   * @param chat - loaded chat projection
   * @returns the assemble context and resolved response-length config
   */
  private async buildAssembleContext(
    params: PromptParams,
    actor: AssembleActor,
    chat: AssembleChat,
  ): Promise<{ ctx: AssembleContext; resolvedResponseLength: ResponseLengthConfig }> {
    // ── Resolve output style + response length (chat → user → server) ──
    const gmConfig = parseJsonOr<GmConfig | null>(chat.gm_config, null,);

    // Single-assembly injection gate (epic-hidden-carriage-context): active
    // only when the chat opted into the hidden carriage, or an explicit
    // params.assembleRole override requests one. Absent → sections render
    // unfiltered, keeping the toggle-off prompt byte-identical to the
    // pre-feature baseline.
    const injectables = isCarriageEnabled(chat.gm_config,) || params.assembleRole !== undefined
      ? createAssemblyGate(params.assembleRole ?? (gmConfig?.assistantRole === "gm" ? "gm" : "player"),)
      : undefined;

    const userPrefs = await loadUserPromptPreferences(this.db, params.userId,);
    const userOutputStylePreset = userPrefs.outputStylePreset;
    const userResponseLengthPreset = userPrefs.responseLengthPreset;
    const userCustomInstructions = userPrefs.customInstructions;
    const resolvedOutputStyle = resolveOutputStyle(
      chat.output_style_preset as OutputStylePreset | null,
      gmConfig?.outputStyle ?? null,
      userOutputStylePreset,
      params.config?.generation?.chatDefaults?.outputStyle ?? null,
    );

    const rawChatPreset: unknown = chat.response_length_preset;
    const chatPreset = typeof rawChatPreset === "string" && isValidPreset(rawChatPreset,) ? rawChatPreset : null;
    const resolvedResponseLength = buildLengthConfig(
      chatPreset ?? userResponseLengthPreset ?? "medium",
      undefined,
      chat.response_length_custom ?? undefined,
    );

    // Per-world setup overlay: apply scenario/system-prompt overrides for the
    // chat's world (character_world_setup). Non-null overrides win over the
    // base actor setup; the base value is untouched.
    let effectiveActor = actor;
    let worldSystemPromptOverride: string | null = null;
    let worldSystemPrompt: string | null = null;
    if (chat.world_id) {
      const setup = await this.db
        .selectFrom("character_world_setup",)
        .select(["scenario_override", "system_prompt_override",],)
        .where("actor_id", "=", params.actorId,)
        .where("world_id", "=", chat.world_id,)
        .executeTakeFirst();

      if (setup && (setup.scenario_override !== null || setup.system_prompt_override !== null)) {
        effectiveActor = {
          ...actor,
          scenario: setup.scenario_override ?? actor.scenario,
          system_prompt: setup.system_prompt_override ?? actor.system_prompt,
        };

        worldSystemPromptOverride = setup.system_prompt_override;
      }

      // World-level global directive (migration 060): precedence below the
      // chat override, above the per-(character,world) setup override.
      const worldRow = await this.db
        .selectFrom("worlds",)
        .select(["system_prompt",],)
        .where("id", "=", chat.world_id,)
        .executeTakeFirst();

      worldSystemPrompt = worldRow?.system_prompt ?? null;
    }

    // Per-chat prompt override — highest precedence, above world-setup and
    // character prompts (TASK-PROMPT-TEMPLATE-PER-CHAT-OVERRIDE-UX).
    if (chat.prompt_override) {
      effectiveActor = {
        ...effectiveActor,
        system_prompt: chat.prompt_override,
      };
    }

    const isStory = params.includeStoryContext ?? chat.mode === ChatMode.Story;

    // Resolve token budget: explicit param > chat setting > model capability
    // registry > default 32K. The registry is only queried when neither the
    // explicit override nor a usable chat setting already decides it.
    const chatMaxTokens = chat.context_max_tokens;
    let registryBudget: number | null = null;
    if (
      !isUsableContextBudget(params.tokenBudget,) && !isUsableContextBudget(chatMaxTokens,) &&
      params.providerId
    ) {
      registryBudget = await getContextWindowForModel(this.db, params.providerId, params.modelId,);
    }

    const tokenBudget = resolveContextBudget({
      explicit: params.tokenBudget,
      chatMaxTokens,
      registryMaxTokens: registryBudget,
    },);

    // Wire the emotion prompt-injection loop: the emotionAvatar section fires
    // only when params.emotion (or emotionAvatar) is set. Every generation
    // callsite omits it, so default it to the character's persisted mood
    // (character_mood.current_mood, kept current by the mood/emotion hooks).
    // An explicit caller override always wins.
    const currentEmotion = params.emotion ?? await this.resolveCurrentEmotion(params, chat,);
    let efParams = currentEmotion ? { ...params, emotion: currentEmotion, } : params;

    // Wire the outfit narration loop (TASK-wardrobe-story-gm-integration):
    // the outfitContext section fires only when params.outfit is set. Resolved
    // through the wardrobe ladder (chat override > location rule > default
    // outfit) so narration sees situational appearance. Best-effort, like the
    // mood lookup above.
    efParams = await withResolvedOutfit(this.db, efParams, chat,);

    // Wire the assistant-personality voice (epic-character-multi-personality):
    // the assistantPersonality section fires only when params.assistantPersonality
    // is set. Resolved from the chat's `gm_config.assistantPersonality` binding
    // (canonical preset or character-as-assistant); server-default chats emit
    // nothing. Best-effort, like the mood/outfit lookups above.
    efParams = await withResolvedPersonality(this.db, efParams, chat,);

    const ctx: AssembleContext = {
      db: this.db,
      actor: effectiveActor,
      // Pass through the raw override values so `system.ts` can wrap them
      // with a clear "untrusted user content" marker (TASK-character-world-
      // prompt-overrides-injected-verbatim-as-system).
      chat: {
        ...chat,
        prompt_override: chat.prompt_override ?? null,
        world_system_prompt_override: worldSystemPromptOverride,
        world_system_prompt: worldSystemPrompt,
      },
      params: efParams,
      tokenBudget,
      config: efParams.config,
      task: efParams.task,
      action: efParams.action,
      assistantName: efParams.assistantName,
      gmName: efParams.gmName,
      outputStyle: resolvedOutputStyle,
      responseLength: resolvedResponseLength,
      userCustomInstructions,
      isStory,
      injectables,
      randomFn: efParams.randomFn,
      parentMessageId: efParams.parentMessageId ?? null,
      loreTrace: [],
    };

    return { ctx, resolvedResponseLength, };
  }
  /**
   * Resolve the character's current emotional state for prompt injection.
   * @param params - Prompt params (emotion field read for the actor/world)
   * @param chat - Assembled chat projection (provides the world scope)
   * @returns The persisted current mood string, or undefined when mood is
   *   absent/empty (in which case the emotionAvatar section stays off).
   */
  private async resolveCurrentEmotion(params: PromptParams, chat: AssembleChat,): Promise<string | undefined> {
    try {
      const mood = await MoodService(this.db,).getMood(params.actorId, chat.world_id ?? undefined,);
      return mood?.currentMood || undefined;
    } catch (error) {
      // Mood lookup is best-effort — never fail or slow down generation when
      // the store is unavailable (e.g. mock DBs in tests/embedding contexts).
      getLogger().debug("prompt-assembler: mood lookup failed, skipping emotion injection", { err: error, },);
      return undefined;
    }
  }
}

export { parseJsonOr, } from "./prompt-utils";

/**
 * Read the actor-level LLM template override from the actor's settings JSON.
 * @param settingsJson - Raw `actors.settings` text
 * @returns The referenced template id, or null when unset/malformed.
 */
function actorSettingsTemplateId(settingsJson: string | null | undefined,): string | null {
  if (!settingsJson) { return null; }
  const parsed = parseJsonOr<unknown>(settingsJson, null,);
  if (parsed === null || typeof parsed !== "object") { return null; }
  const templateId = (parsed as { prompt_template_id?: unknown }).prompt_template_id;
  return typeof templateId === "string" ? templateId : null;
}
