// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared generation core for the VN routes (choices, questions, story):
 * first-actor lookup → prompt assembly → provider resolution → completion.
 * Per-route differences (system prompt purpose, task tag, user-turn content,
 * temperature/token defaults, JSON list field) stay in the route modules.
 */
import type { Kysely, } from "kysely";
import { PromptAssembler, } from "../../assistant/prompt-assembler";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { resolveProvider, } from "../../generation/providers/registry";
import { compactMessagesBestEffort, } from "../../generation/summary-checkpoint";
import { resolveSystemPrompt, } from "../../prompts";
import { jsonParseOr, } from "../../utils";
import { jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { guardVnGenerateChat, } from "./guards";
import type { VnGenerateRouteOpts, } from "./types";

/** Args for {@link runVnGeneration}. */
export interface VnGenerationArgs {
  database: Kysely<DB>;
  config: Config;
  chatId: string;
  /** Provider-resolution identity (every route passes the caller). */
  userId: string;
  /** Assembler identity; choices historically omits it, so it stays optional. */
  promptUserId?: string;
  promptPurpose: string;
  task: string;
  userContent: string;
  temperature: number;
  maxTokens: number;
}

/** Result of {@link runVnGeneration}: raw completion plus response metadata. */
export interface VnGenerationOutcome {
  content: string;
  metadata: {
    model?: string;
    provider?: string;
  };
}

/** Minimal handler context the VN envelope needs. */
export interface VnGenerateCtx {
  params: { id: string };
  userRole?: string | null;
}

/**
 * Assemble the chat prompt, append the route's user turn, resolve the
 * caller's provider, and complete one generation.
 * @returns The completion content and the model/provider metadata.
 */
export async function runVnGeneration(args: VnGenerationArgs,): Promise<VnGenerationOutcome> {
  const { database, config, chatId, userId, } = args;
  const assembler = new PromptAssembler(database,);

  // First actor in chat anchors the prompt assembly.
  const firstParticipant = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .where("chat_participants.chat_id", "=", chatId,)
    .select("actors.id",)
    .limit(1,)
    .executeTakeFirst();

  // Resolve the provider first so assembly sees the same provider the
  // completion below uses (task routing / context window).
  const resolved = await resolveProvider({ config, userId, db: database, },);

  const assembled = await assembler.assemble({
    chatId,
    actorId: firstParticipant?.id ?? "",
    modelId: "default",
    providerId: resolved.resolvedProviderName,
    userId: args.promptUserId,
    systemPromptOverride: resolveSystemPrompt(config.templates.llm, args.promptPurpose,),
    includeStoryContext: true,
    includeExamples: false,
    config,
    task: args.task,
  },);

  let messages: typeof assembled.messages = [
    ...assembled.messages,
    { role: "user" as const, content: args.userContent, },
  ];

  // Shared compaction helper (CM-compaction-paths): an over-budget VN prompt
  // is folded through a summary checkpoint instead of being sent whole.
  messages = await compactMessagesBestEffort(database, config, messages, assembled.tokenBudget,);

  const response = await resolved.provider.complete({
    model: resolved.resolvedModel,
    messages,
    apiKey: resolved.resolvedApiKey,
    params: {
      temperature: args.temperature,
      maxTokens: args.maxTokens,
    },
  },);

  return {
    content: response.content,
    metadata: {
      model: resolved.resolvedModel,
      provider: resolved.resolvedProviderName,
    },
  };
}

/**
 * Parse a JSON list completion (`{ "<field>": [...] }`) and cap it at
 * `count` items. A payload missing the field throws here exactly as the
 * per-route `parsed[field].slice(...)` did, so callers keep their 500 path.
 * @returns The capped list.
 */
export function parseVnJsonList<T,>(content: string, field: string, count: number,): T[] {
  const parsed = jsonParseOr<Record<string, T[]>>(content, { [field]: [], },);
  return parsed[field]!.slice(0, count,);
}

/**
 * Guarded VN generation request envelope shared by the three routes:
 * auth → chat/age/NSFW gate → generate+persist → `{ data }` response, with
 * the uniform 500 on failure (`onError` lets questions keep its error log).
 * @returns The response for this request.
 */
export async function handleVnGenerateRequest(
  ctx: VnGenerateCtx,
  opts: VnGenerateRouteOpts,
  generate: (chatId: string, userId: string,) => Promise<unknown>,
  onError?: (error: unknown, chatId: string,) => void,
): Promise<Response> {
  const userId = requireUserId(ctx,);
  if (typeof userId !== "string") { return userId; }

  const { id: chatId, } = ctx.params;
  const rejection = await guardVnGenerateChat({
    database: opts.database,
    config: opts.config,
    chatId,
    userId,
    userRole: ctx.userRole ?? null,
  },);

  if (rejection) { return rejection; }

  try {
    const result = await generate(chatId, userId,);
    return jsonResponse({ data: result, },);
  } catch (error) {
    onError?.(error, chatId,);
    return jsonError("Generation failed", 500,);
  }
}
