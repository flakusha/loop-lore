// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * BuildPrompt — assemble the message list + system prompt for a generation
 * request, applying best-effort context compaction when the assembled prompt
 * exceeds 85% of the token budget.
 *
 * Extracted from generate-route.ts (pure refactor, no behavior change).
 * Throws on assembly failure; the caller converts this to a 422 jsonError.
 */

import type { Kysely, } from "kysely";
import { PromptAssembler, } from "../../assistant/prompt-assembler";
import { reconcileSectionsAfterCompaction, } from "../../assistant/prompt-budget";
import type { CompressionMetadata, PromptSectionReport, } from "../../assistant/prompt/types";
import { activeBranchId, } from "../../chat/service/branch-helpers";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { dispatchPluginEvent, emitPluginEvent, } from "../../plugins/event-bus";
import { registry, } from "../../plugins/registry";
import { resolveSystemPrompt, } from "../../prompts";
import { attachHistoryImages, resolveSupportsVision, } from "../attachment-images";
import { emitPromptAssembled, } from "../prompt-events";
import { compactWithCheckpoint, } from "../summary-checkpoint";
import type { GenerationMessage, } from "../types";
import type { GenerateRequest, } from "./types";

/** */
export interface BuildPromptOpts {
  input: GenerateRequest;
  database: Kysely<DB>;
  resolvedModel: string;
  resolvedProviderName: string;
  cfg: Config;
  /** Authenticated user ID — enables the userPersona prompt section (impersonation/persona). */
  userId?: string;
  /**
   * Other chat participant actor IDs (group-chat context). When non-empty
   * the `groupParticipantsSection` fires and inserts character cards for
   * the other non-user actors in the chat. Excludes the generating actor
   * itself. The handler resolves this from `chat_participants` joined with
   * `actors` (filtering `actor_type <> 'user'`).
   */
  groupParticipantIds?: string[];
  /**
   * Inject the actor's `mes_example` few-shot pairs into the prompt.
   * Defaults to `true` for chat-reply so SillyTavern-character authoring
   * conventions actually take effect; callers (vn-generate, gm-decision)
   * can still pass `false` explicitly. `GenerateRequest.includeExamples`
   * overrides this default when provided.
   */
  includeExamples?: boolean;
}

/**
 * @param root0
 * @param root0.input
 * @param root0.database
 * @param root0.resolvedModel
 * @param root0.resolvedProviderName
 * @param root0.cfg
 * @param root0.userId
 * @param root0.groupParticipantIds
 * @param root0.includeExamples
 * @returns {Promise<{ messages: GenerationMessage[]; systemPrompt: string | undefined; }>}
 */
export async function buildPrompt({
  input,
  database,
  resolvedModel,
  resolvedProviderName,
  cfg,
  userId,
  groupParticipantIds,
  includeExamples,
}: BuildPromptOpts,): Promise<{
  messages: GenerationMessage[];
  systemPrompt: string | undefined;
  /** What budget drops + compaction removed (TASK-ctx-metrics). */
  compression: CompressionMetadata;
  /** Per-section assembly report, empty for caller-supplied prompts. */
  sections: PromptSectionReport[];
  /** Max tokens implied by the resolved response-length preset, when assembled. */
  responseLengthMaxTokens: number | undefined;
}> {
  if (input.prompt && input.prompt.length > 0) {
    return {
      messages: input.prompt,
      systemPrompt: input.systemPrompt,
      compression: { droppedTokens: 0, droppedSections: [], compacted: false, compactedTokens: 0, },
      sections: [],
      responseLengthMaxTokens: undefined,
    };
  }

  const assembler = new PromptAssembler(database,);
  // Caller override > opts override > default-true for chat-reply (mes_example
  // is the documented SillyTavern few-shot mechanism; the prior default of
  // false silently broke it — see BUG-example-dialogue-mes-example).
  const wantsExamples = input.includeExamples ?? includeExamples ?? true;
  const assembled = await assembler.assemble({
    actorId: input.actorId,
    chatId: input.chatId,
    modelId: resolvedModel,
    providerId: resolvedProviderName,
    userId,
    systemPromptOverride: input.systemPrompt,
    systemPromptFallback: resolveSystemPrompt(cfg.templates.llm, "assistant",),
    config: cfg,
    groupParticipantIds,
    includeExamples: wantsExamples,
    spoilerFree: input.spoilerFree,
    parentMessageId: input.parentMessageId,
    task: "chat-reply",
  },);

  await emitPromptAssembled(assembled, { chatId: input.chatId, actorId: input.actorId, task: "chat-reply", },);

  let messages = assembled.messages;
  let sections = assembled.sections;
  const systemPrompt = assembled.systemPrompt;
  const compression: CompressionMetadata = assembled.compression ??
    { droppedTokens: 0, droppedSections: [], compacted: false, compactedTokens: 0, };

  // TASK-harness-hook-contract: compact.before veto skips compaction (proceed
  // with full context); compact.after is notify-only with { trigger, summary }.
  const compactBefore = await dispatchPluginEvent(
    registry.getAllEventHandlers(),
    "compact.before",
    {
      trigger: "auto",
      chatId: input.chatId,
      tokenCount: assembled.tokenCount,
      tokenBudget: assembled.tokenBudget,
    },
    { phase: "pre", stopOnVeto: true, },
  );

  const compactVeto = compactBefore.results.find((result,) => result.veto === true);

  if (!compactVeto) {
    try {
      const { messages: compacted, compacted: didCompact, droppedTokens, summary, } = await compactWithCheckpoint({
        database,
        messages,
        tokenBudget: assembled.tokenBudget,
        branchId: (await activeBranchId(database, input.chatId,)) ?? undefined,
        config: cfg,
      },);

      if (didCompact) {
        sections = reconcileSectionsAfterCompaction(messages, sections, compacted,);
        messages = compacted;
        compression.compacted = true;
        compression.compactedTokens = droppedTokens;
        if (summary !== undefined) { compression.summary = summary; }
      }

      await emitPluginEvent(
        registry.getAllEventHandlers(),
        "compact.after",
        { trigger: "auto", summary, },
        { phase: "post", },
      );
    } catch {
      /* compaction is best-effort; proceed with full context on failure */
    }
  }

  // Chat image attachments → provider inline `images` (vision models only;
  // fail-closed per attachment — see attachment-images.ts).
  messages = await attachHistoryImages({
    database,
    messages,
    chatId: input.chatId,
    uploadDir: cfg.assets.uploadDir,
    supportsVision: await resolveSupportsVision(database, resolvedProviderName, resolvedModel,),
    userId,
  },);

  return {
    messages,
    systemPrompt,
    compression,
    sections,
    responseLengthMaxTokens: assembled.responseLength?.maxTokens,
  };
}
