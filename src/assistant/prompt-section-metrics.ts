// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Prompt section metrics preview.
 *
 * Runs the production prompt assembler for a chat and returns only the
 * per-section measurements (name, chars, tokens, dropped) plus total/budget.
 * Prompt contents never leave this module.
 */
import type { Kysely, } from "kysely";
import { getContextWindowForModel, } from "../admin/model-capabilities";
import type { GmConfig, } from "../chat/types/config";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { resolveActor, } from "../generation/auto-gen/resolve-actor";
import { resolveGmRoleSystemPrompt, } from "../generation/auto-gen/resolve-mode";
import { DEFAULT_CONTEXT_WINDOW, } from "../generation/context-window-config";
import { resolveGenerateTarget, } from "../generation/generate-route/resolve-options";
import { resolveSystemPrompt, } from "../prompts";
import { jsonParseOr, } from "../utils";
import { PromptAssembler, } from "./prompt-assembler";

/** Section metrics safe to return to the browser (no prompt contents). */
export interface PromptSectionMetric {
  name: string;
  chars: number;
  tokens: number;
  dropped: boolean;
}

/** Response payload for the prompt section explorer. */
export interface PromptSectionMetrics {
  sections: PromptSectionMetric[];
  total: number;
  budget: number;
}

/** Optional preview overrides. */
export interface PromptSectionMetricsOptions {
  /** Explicit chat participant to preview as (validated against membership). */
  actorId?: string;
  /** Explicit provider pin (falls back to production main-model resolution). */
  provider?: string;
  /** Explicit model pin (falls back to production main-model resolution). */
  modelId?: string;
}

/** Thrown when an explicit preview actor is not a member of the chat. */
export class PromptSectionActorNotFoundError extends Error {
  constructor(actorId: string,) {
    super(`Actor "${actorId}" is not a participant of this chat`,);
    this.name = "PromptSectionActorNotFoundError";
  }
}

interface ResolvedPreviewTarget {
  providerId: string | undefined;
  modelId: string;
}

async function resolvePreviewTarget(
  config: Config,
  database: Kysely<DB>,
  opts: PromptSectionMetricsOptions,
): Promise<ResolvedPreviewTarget> {
  const target = await resolveGenerateTarget({
    input: { provider: opts.provider, modelId: opts.modelId, },
    cfg: config,
    database,
  },);

  const generation = config.generation;
  const providerName = target.provider ?? generation?.defaultProvider ?? "";
  const providerId = providerName || generation?.providers?.openaiCompatible?.[0]?.name || undefined;
  let modelId = target.model ?? "";
  if (!modelId && providerId) {
    modelId = generation?.defaultModels?.[providerId] ?? "";
  }

  return { providerId, modelId, };
}

async function resolvePromptBudget(
  database: Kysely<DB>,
  target: ResolvedPreviewTarget,
): Promise<number> {
  if (target.providerId) {
    const registryBudget = await getContextWindowForModel(database, target.providerId, target.modelId,);
    if (registryBudget !== null) { return registryBudget; }
  }

  return DEFAULT_CONTEXT_WINDOW.maxContextTokens;
}

async function resolvePreviewActor(
  database: Kysely<DB>,
  config: Config,
  chatId: string,
  chatType: string | undefined,
  userId: string | null,
  requestedActorId: string | undefined,
): Promise<string | null> {
  if (requestedActorId !== undefined) {
    const participant = await database
      .selectFrom("chat_participants",)
      .select("actor_id",)
      .where("chat_id", "=", chatId,)
      .where("actor_id", "=", requestedActorId,)
      .executeTakeFirst();

    if (!participant) { throw new PromptSectionActorNotFoundError(requestedActorId,); }
    return requestedActorId;
  }

  const resolved = await resolveActor(database, {
    type: chatType,
    chatId,
    userId: userId ?? "",
    config,
  },);

  return resolved?.characterId ?? null;
}

async function loadGroupParticipantIds(
  database: Kysely<DB>,
  chatId: string,
  actorId: string,
): Promise<string[]> {
  const rows = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select("chat_participants.actor_id",)
    .where("chat_participants.chat_id", "=", chatId,)
    .where("actors.actor_type", "<>", "user",)
    .where("chat_participants.actor_id", "<>", actorId,)
    .execute();

  return rows.map((row,) => row.actor_id);
}

/**
 * Assemble the chat prompt and project only section metrics.
 * @param database - Kysely db handle
 * @param config - App config used by prompt assembly
 * @param chatId - Target chat
 * @param userId - Authenticated requester (for persona/preference sections)
 * @param opts - Optional actor/provider/model preview overrides
 * @returns Sanitized section metrics plus total and budget
 * @throws {PromptSectionActorNotFoundError} when an explicit actor is not a participant
 * @throws {unknown} when prompt assembly itself throws
 */
export async function loadPromptSectionMetrics(
  database: Kysely<DB>,
  config: Config,
  chatId: string,
  userId: string | null,
  opts: PromptSectionMetricsOptions = {},
): Promise<PromptSectionMetrics> {
  const chat = await database
    .selectFrom("chats",)
    .select(["type", "mode", "gm_config",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  const target = await resolvePreviewTarget(config, database, opts,);
  const budget = await resolvePromptBudget(database, target,);
  const actorId = await resolvePreviewActor(database, config, chatId, chat?.type, userId, opts.actorId,);
  if (!actorId) {
    return { sections: [], total: 0, budget, };
  }

  const isStory = chat?.mode === "story";
  const gmConfig = chat?.gm_config ? jsonParseOr<GmConfig | null>(chat.gm_config, null,) : null;
  const systemPromptOverride = isStory
    ? gmConfig?.llmConfig?.systemPrompt ?? resolveSystemPrompt(config.templates?.llm, "gm",)
    : resolveGmRoleSystemPrompt({ config, gmConfig: chat?.gm_config, },);

  const groupParticipantIds = !isStory && chat?.type === "group"
    ? await loadGroupParticipantIds(database, chatId, actorId,)
    : undefined;

  const assembled = await new PromptAssembler(database,).assemble({
    actorId,
    chatId,
    providerId: target.providerId,
    modelId: target.modelId,
    tokenBudget: budget,
    userId: isStory ? undefined : userId ?? undefined,
    groupParticipantIds,
    config,
    systemPromptOverride,
    includeExamples: false,
    includeStoryContext: isStory ? true : undefined,
    task: isStory ? "gm-decision" : "auto-reply",
  },);

  return {
    sections: assembled.sections.map((section,) => ({
      name: section.name,
      chars: section.chars,
      tokens: section.tokens,
      dropped: section.dropped,
    })),
    total: assembled.tokenCount,
    budget: assembled.tokenBudget,
  };
}
