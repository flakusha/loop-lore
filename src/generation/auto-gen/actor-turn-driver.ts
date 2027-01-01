// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor-level autonomous turn driver (slice 1+).
 *
 * Actor-level by design: any participant actor can be driven (NPC or advanced
 * character), not only actor_type=npc. The driver enforces participation,
 * mute/impersonation gates, and respects chat pause + global generation hold.
 *
 * - `runAutonomousActorTurn`: existing generation-pipeline turn (text generation).
 * - `runAutonomousActorToolLoop`: bounded tool-capable loop that executes plugin
 *   tool calls (RPG actions etc.) for an autonomous actor.
 */
import type { Kysely, } from "kysely";
import type { AsyncStore, } from "../../async/store";
import { isMuted, } from "../../chat/moderation";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { fetchImpersonatedActorIds, } from "../../group-chat/turn-selector";
import { getLogger, } from "../../logger";
import { registry, } from "../../plugins/registry";
import { executeToolCalls, MAX_TOOL_ROUNDS, } from "../generate-route/tool-execution";
import { gatePluginToolsByRole, } from "../generate-route/tool-gate";
import { isGenerationHeld, } from "../global-hold";
import type { ToolDef, } from "../providers/types";
import type { GenerationMessage, } from "../types";
import { triggerAutoGeneration, } from "./auto-generation";
import { storyStateIsPaused, } from "./cascade-pause-watcher";
import { createDefaultDeps, } from "./deps";

export interface AutonomousActorTurnInput {
  chatId: string;
  actorId: string;
  /** User whose provider keys/config scope generation (chat owner/user context). */
  userId: string;
  /** Optional prompt/context nudging the autonomous turn. */
  userMessage?: string;
  parentMessageId?: string | null;
  requestId?: string;
  asyncStore?: AsyncStore;
}

export interface AutonomousActorTurnResult {
  ok: boolean;
  reason?:
    | "chat_not_found"
    | "chat_paused"
    | "generation_paused"
    | "actor_not_participant"
    | "actor_muted"
    | "actor_impersonated"
    | "generated"
    | "no_provider"
    | "no_tool_calls"
    | "tool_loop_completed";
  toolRounds?: number;
  toolCalls?: number;
}

async function checkGates(
  database: Kysely<DB>,
  input: AutonomousActorTurnInput,
): Promise<AutonomousActorTurnResult | null> {
  const log = getLogger().child({ module: "actor-autonomy", chatId: input.chatId, actorId: input.actorId, },);

  const chat = await database
    .selectFrom("chats",)
    .select(["id", "story_state",],)
    .where("id", "=", input.chatId,)
    .executeTakeFirst();

  if (!chat) { return { ok: false, reason: "chat_not_found", }; }

  if (storyStateIsPaused(chat.story_state,)) {
    return { ok: false, reason: "chat_paused", };
  }

  if (await isGenerationHeld(database,)) {
    return { ok: false, reason: "generation_paused", };
  }

  const membership = await database
    .selectFrom("chat_participants",)
    .select(["actor_id", "muted_until",],)
    .where("chat_id", "=", input.chatId,)
    .where("actor_id", "=", input.actorId,)
    .executeTakeFirst();

  if (!membership) { return { ok: false, reason: "actor_not_participant", }; }

  if (isMuted(membership, Date.now(),)) {
    log.info("autonomous actor turn skipped: muted",);
    return { ok: false, reason: "actor_muted", };
  }

  const impersonated = await fetchImpersonatedActorIds(database, input.chatId,);
  if (impersonated.has(input.actorId,)) {
    log.info("autonomous actor turn skipped: impersonated",);
    return { ok: false, reason: "actor_impersonated", };
  }

  return null;
}

export async function runAutonomousActorTurn(
  database: Kysely<DB>,
  config: Config,
  input: AutonomousActorTurnInput,
): Promise<AutonomousActorTurnResult> {
  const blocked = await checkGates(database, input,);
  if (blocked) { return blocked; }

  await triggerAutoGeneration({
    database,
    config,
    chatId: input.chatId,
    parentMessageId: input.parentMessageId ?? null,
    userId: input.userId,
    userMessage: input.userMessage,
    _cascadeActorId: input.actorId,
    requestId: input.requestId,
    asyncStore: input.asyncStore,
  },);

  return { ok: true, reason: "generated", };
}

function toToolDefs(): ToolDef[] {
  return registry.getAllTools().map((tool,) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters as unknown as Record<string, unknown>,
    },
  }));
}

export async function runAutonomousActorToolLoop(
  database: Kysely<DB>,
  config: Config,
  input: AutonomousActorTurnInput & { maxRounds?: number },
): Promise<AutonomousActorTurnResult> {
  const blocked = await checkGates(database, input,);
  if (blocked) { return blocked; }

  const log = getLogger().child({ module: "actor-autonomy", chatId: input.chatId, actorId: input.actorId, },);
  const d = createDefaultDeps();
  const resolved = await d.resolveProvider({
    provider: undefined,
    model: undefined,
    userId: input.userId,
    config,
    db: database,
  },);

  if (!resolved) { return { ok: false, reason: "no_provider", }; }

  const actor = await database
    .selectFrom("actors",)
    .select(["id", "display_name", "agent_role",],)
    .where("id", "=", input.actorId,)
    .executeTakeFirst();

  if (!actor) { return { ok: false, reason: "actor_not_participant", }; }

  const gatedTools = gatePluginToolsByRole(toToolDefs(), (actor.agent_role ?? "primary") as never,);
  if (gatedTools.length === 0) {
    return { ok: true, reason: "no_tool_calls", toolRounds: 0, toolCalls: 0, };
  }

  const messages: GenerationMessage[] = [
    {
      role: "system",
      content:
        `You are ${actor.display_name} acting autonomously in a roleplay world. Use available RPG tools when useful. Prefer safe, in-world actions. Do not impersonate other actors.`,
    },
    {
      role: "user",
      content: input.userMessage ?? "Take one autonomous in-world action turn if appropriate. Use tools when needed.",
    },
  ];

  const maxRounds = Math.max(1, Math.min(input.maxRounds ?? MAX_TOOL_ROUNDS, MAX_TOOL_ROUNDS,),);
  let totalToolCalls = 0;

  for (let round = 0; round < maxRounds; round++) {
    const result = await resolved.provider.complete({
      model: resolved.resolvedModel,
      messages,
      tools: gatedTools,
      apiKey: resolved.resolvedApiKey,
      params: { temperature: 0.2, maxTokens: 500, },
    },);

    const toolCalls = result.toolCalls ?? [];
    if (toolCalls.length === 0) {
      return { ok: true, reason: "tool_loop_completed", toolRounds: round, toolCalls: totalToolCalls, };
    }

    totalToolCalls += toolCalls.length;
    messages.push({
      role: "assistant",
      content: result.content ?? "",
      tool_calls: toolCalls.map((tc,) => ({
        id: tc.id,
        type: "function" as const,
        function: { name: tc.function.name, arguments: tc.function.arguments, },
      })),
    } as GenerationMessage,);

    const toolResults = await executeToolCalls(
      toolCalls.map((tc,) => ({ id: tc.id, function: { name: tc.function.name, arguments: tc.function.arguments, }, })),
      {
        db: database,
        actorId: input.actorId,
        chatId: input.chatId,
        allowedToolNames: gatedTools.map((t,) => t.function.name),
      },
    );

    messages.push(...toolResults,);
    log.debug("autonomous tool round", { round, toolCalls: toolCalls.length, },);
  }

  return { ok: true, reason: "tool_loop_completed", toolRounds: maxRounds, toolCalls: totalToolCalls, };
}
