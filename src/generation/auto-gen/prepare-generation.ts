// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Prompt-preparation step for auto-generation.
 *
 * Resolves the provider, assembles the prompt (with GM-role system prompt
 * override), and starts generation tracking when a parent message exists.
 *
 * Note: emotion context for the `emotionAvatar` prompt section is resolved
 * by `PromptAssembler` (src/assistant/prompt-assembler.ts) from the
 * actor's persisted `character_mood.current_mood`, kept current by the
 * mood/emotion hooks. The previous user-message scan
 * (`detectAvatarChangeIntent`) was removed: it ran on the user's input
 * and biased the LLM toward the user's mood, which is the opposite of
 * what avatar binding wants (the avatar should reflect the assistant's
 * reply, not the user's prompt).
 */
import type { Kysely, } from "kysely";
import { resolveModelRole, } from "../../admin/model-roles";
import { reconcileSectionsAfterCompaction, } from "../../assistant/prompt-budget";
import type { CompressionMetadata, PromptSectionReport, } from "../../assistant/prompt/types";
import { activeBranchId, } from "../../chat/service/branch-helpers";
import type { Config, } from "../../config/schema";
import { ModelRole, } from "../../db/enums-core";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";
import { asError, uid, } from "../../utils";
import { defaultTokenCount, } from "../context-window-config";
import { emitPromptAssembled, } from "../prompt-events";
import type { UserApiKeyResolver, } from "../providers/types";
import { readActorPin, readChatPin, } from "../routing/pool";
import { compactWithCheckpoint, } from "../summary-checkpoint";
import type { GenerationMessage, } from "../types";
import type { GenDeps, } from "./deps";

/** */
export interface PrepareGenerationOpts {
  d: GenDeps;
  database: Kysely<DB>;
  config: Config;
  chatId: string;
  /** Null for initial greeting (no generation tracking). */
  parentMessageId: string | null;
  userId: string;
  actorId: string;
  /** True for group chats — the assembler excludes the generating actor. */
  isGroupChat: boolean;
  /** Resolved GM system prompt (from the `"gm"` assistant role), if any. */
  systemPromptOverride?: string;
}

/** */
export interface PreparedGeneration {
  resolved: {
    resolvedModel: string;
    resolvedProviderName: string;
    resolvedApiKey?: string;
    resolveApiKey: UserApiKeyResolver;
    pinned?: boolean;
    provider: { capabilities: { streaming: boolean } };
  };
  prompt: { messages: GenerationMessage[]; sections?: PromptSectionReport[]; compression?: CompressionMetadata };
  /** Generation tracking (undefined for initial greeting). */
  tracking?: { attemptId: string; abortSignal: AbortSignal };
}

/**
 * Resolve provider, assemble the prompt, and start generation tracking.
 * @param opts
 * @returns The resolved provider, assembled prompt, and (when applicable) the
 *   generation tracking handle.
 */
export async function prepareGeneration(opts: PrepareGenerationOpts,): Promise<PreparedGeneration> {
  const {
    d,
    database,
    config,
    chatId,
    parentMessageId,
    userId,
    actorId,
    isGroupChat,
    systemPromptOverride,
  } = opts;

  const log = getLogger().child({ module: "auto-gen", },);

  // Strict-select precedence (Slices 5+10): per-actor pin
  // (`actors.settings`) > per-chat pin (`chats.gm_config`) > admin role
  // chain. Group-cascade participants route by their OWN pin; a
  // participant with no pin falls through independently (chat pin, then
  // role/auto) — routing is never made uniform across participants.
  let roleProvider: string | undefined;
  let roleModel: string | undefined;
  let pinned = false;
  const actorPin = await readActorPin(database, actorId,);
  const chatPin = actorPin.provider !== undefined || actorPin.model !== undefined
    ? actorPin
    : await readChatPin(database, chatId,);

  if (chatPin.provider !== undefined || chatPin.model !== undefined) {
    roleProvider = chatPin.provider;
    roleModel = chatPin.model;
    pinned = true;
  } else {
    // Auto turns follow the same role chain as interactive turns (DB
    // override > config role > ranking > server default). A resolution
    // failure degrades to the old provider-default dispatch rather than
    // aborting the reply.
    try {
      const role = await resolveModelRole(ModelRole.Main, config, database,);
      roleProvider = role.provider || undefined;
      roleModel = role.model || undefined;
    } catch (error) {
      log.warn("model role resolution failed; using provider defaults", {
        error: asError(error,).message,
      },);
    }
  }

  const resolved = await d.resolveProvider({
    provider: roleProvider,
    model: roleModel,
    userId,
    config,
    db: database,
    pinned,
  },);

  log.debug("provider resolved", { provider: resolved.resolvedProviderName, model: resolved.resolvedModel, },);
  const assembler = d.createPromptAssembler(database,);

  let groupParticipantIds: string[] | undefined;
  if (isGroupChat) {
    const participants = await database
      .selectFrom("chat_participants",)
      .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
      .select(["chat_participants.actor_id",],)
      .where("chat_id", "=", chatId,)
      .where("actors.actor_type", "<>", "user",)
      .execute();

    const participantIds: string[] = [];
    for (const p of participants) { if (p.actor_id !== actorId) { participantIds.push(p.actor_id,); } }
    groupParticipantIds = participantIds;
  }

  const prompt = await assembler.assemble({
    actorId,
    chatId,
    modelId: resolved.resolvedModel,
    providerId: resolved.resolvedProviderName,
    userId,
    groupParticipantIds,
    config,
    systemPromptOverride,
    parentMessageId,
    task: "auto-reply",
  },);

  await emitPromptAssembled(prompt, { chatId, actorId, task: "auto-reply", },);

  // Compact against the budget the assembler actually enforced, not the 32K
  // default: a model with a smaller context window would otherwise pass a
  // prompt the provider rejects straight through.
  const beforeCompaction = [...prompt.messages,];
  const compaction = await compactWithCheckpoint({
    database,
    messages: prompt.messages,
    tokenBudget: prompt.tokenBudget,
    branchId: (await activeBranchId(database, chatId,)) ?? undefined,
    config,
    requireShrink: true,
  },);

  if (compaction.compacted) {
    prompt.messages = compaction.messages;
    let compactedTokenCount = 0;
    for (const message of prompt.messages) { compactedTokenCount += defaultTokenCount(message.content,); }
    prompt.tokenCount = compactedTokenCount;
    prompt.compression = {
      droppedTokens: prompt.compression?.droppedTokens ?? 0,
      droppedSections: prompt.compression?.droppedSections ?? [],
      compacted: true,
      compactedTokens: compaction.droppedTokens,
      summary: compaction.summary,
    };

    if (prompt.sections) {
      prompt.sections = reconcileSectionsAfterCompaction(beforeCompaction, prompt.sections, prompt.messages,);
    }
  }

  log.debug("prompt assembled", { messageCount: prompt.messages.length, },);

  // For initial greeting (no parentMessageId), skip generation tracking
  // to avoid NOT NULL FK constraint on generation_attempts.parent_message_id.
  let tracking: { attemptId: string; abortSignal: AbortSignal } | undefined;
  if (parentMessageId) {
    tracking = await d.startGenerationTracking({
      options: {
        chatId,
        parentMessageId,
        actorId,
        modelId: resolved.resolvedModel,
        provider: resolved.resolvedProviderName,
        prompt: prompt.messages,
        idempotencyKey: uid(),
      },
      db: database,
    },);
  }

  return { resolved, prompt, tracking, };
}
