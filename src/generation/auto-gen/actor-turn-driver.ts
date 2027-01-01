// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor-level autonomous turn driver (slice 1).
 *
 * Runs one autonomous generation turn for a specific chat participant actor.
 * Actor-level by design: any participant actor can be driven (NPC or advanced
 * character), not only actor_type=npc. The driver enforces participation,
 * mute/impersonation gates, and then delegates to the existing generation
 * pipeline.
 *
 * Tool-capable route-loop reuse is the next slice; this slice establishes the
 * actor-level entrypoint and safety gates.
 */
import type { Kysely, } from "kysely";
import type { AsyncStore, } from "../../async/store";
import { isMuted, } from "../../chat/moderation";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { fetchImpersonatedActorIds, } from "../../group-chat/turn-selector";
import { getLogger, } from "../../logger";
import { triggerAutoGeneration, } from "./auto-generation";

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
    | "actor_not_participant"
    | "actor_muted"
    | "actor_impersonated"
    | "generated";
}

export async function runAutonomousActorTurn(
  database: Kysely<DB>,
  config: Config,
  input: AutonomousActorTurnInput,
): Promise<AutonomousActorTurnResult> {
  const log = getLogger().child({ module: "actor-autonomy", chatId: input.chatId, actorId: input.actorId, },);

  const chat = await database
    .selectFrom("chats",)
    .select(["id",],)
    .where("id", "=", input.chatId,)
    .executeTakeFirst();
  if (!chat) { return { ok: false, reason: "chat_not_found", }; }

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
