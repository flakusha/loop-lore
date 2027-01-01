// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/commands/reroll-emotion.ts
//
// /reroll-emotion — re-roll an actor's emotion-avatar slots from chat.
//
// Delegates to the emotion-avatar SERVICE (`EmotionAvatarService`, the same
// call the regenerate HTTP route makes) — never to the HTTP route itself.
// Actor resolution follows the command context: an explicit `@Name`/id token
// must be a participant of this chat (group-chat @mention, gm-guidance
// precedent); otherwise the impersonated `currentCharacter`, else the first
// non-user participant (/stats precedent). The result carries the same
// `regenerate-emotion-avatars` action the actor panel dispatches, so the
// avatar event renders in chat through the existing avatar action handler.

import type { Kysely, } from "kysely";
import { AvatarService, } from "../../characters/services/avatar-service";
import { EmotionAvatarService, } from "../../characters/services/emotion-avatar-service";
import { EmotionType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { msg, sys, } from "./i18n/system-message";
import {
  type CommandContext,
  type CommandResult,
  registerCommand,
  type SystemMessageDescriptor,
} from "./registry";

/**
 * Resolve the re-roll target: an explicit @Name/id token must name a
 * participant of this chat; otherwise the impersonated currentCharacter,
 * else the first non-user participant.
 * @param options
 * @param options.db
 * @param options.chatId
 * @param options.token
 * @param options.currentCharacterId
 * @returns Actor id plus display name, or null when no actor resolves.
 */
async function resolveTargetActor(options: {
  db: Kysely<DB>;
  chatId: string;
  token: string | undefined;
  currentCharacterId: string | undefined;
},): Promise<{ id: string; displayName: string } | null> {
  const { db, chatId, token, currentCharacterId, } = options;
  if (token) {
    const needle = token.replace(/^@/, "",).toLowerCase();
    const participants = await db
      .selectFrom("chat_participants",)
      .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
      .select(["chat_participants.actor_id", "actors.display_name",],)
      .where("chat_participants.chat_id", "=", chatId,)
      .execute();

    for (const p of participants) {
      if (p.actor_id === token || p.display_name.toLowerCase() === needle) {
        return { id: p.actor_id, displayName: p.display_name, };
      }
    }

    return null;
  }

  if (currentCharacterId) {
    const actor = await db
      .selectFrom("actors",)
      .select(["display_name",],)
      .where("id", "=", currentCharacterId,)
      .executeTakeFirst();

    if (actor) { return { id: currentCharacterId, displayName: actor.display_name, }; }
  }

  const character = await db
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select(["actors.id", "actors.display_name",],)
    .where("chat_participants.chat_id", "=", chatId,)
    .where("actors.actor_type", "!=", "user",)
    .executeTakeFirst();

  return character ? { id: character.id, displayName: character.display_name, } : null;
}

/**
 * Split raw args into an optional actor token plus emotion slots. A leading
 * token that is not a known emotion names the actor; the rest must be valid
 * slots. An unknown slot comes back as the `error` message instead of slots.
 * @param args - Raw command args.
 * @returns Actor token plus validated lowercase slots, or the error message.
 */
function splitActorAndSlots(args: string[],): {
  actorToken: string | undefined;
  emotions: EmotionType[] | undefined;
  error?: SystemMessageDescriptor;
} {
  const slots = Object.values(EmotionType,);
  const [first, ...rest] = args;
  const actorToken = first !== undefined && !slots.includes(first.toLowerCase() as EmotionType,) ? first : undefined;
  const slotTokens = actorToken !== undefined ? rest : args;
  const invalid = slotTokens.filter((slot,) => !slots.includes(slot.toLowerCase() as EmotionType,));
  if (invalid.length > 0) {
    return {
      actorToken,
      emotions: undefined,
      error: msg("assistant.rerollEmotion.unknownSlot", { slot: invalid[0] ?? "", slots: slots.join(", ",), },),
    };
  }

  const emotions = slotTokens.length > 0
    ? slotTokens.map((slot,) => slot.toLowerCase()) as EmotionType[]
    : undefined;

  return { actorToken, emotions, };
}

/**
 * Start the slot-replace batch through the service and build the avatar
 * action result the chat renders through the existing avatar action handler.
 * @param options
 * @param options.db
 * @param options.target
 * @param options.baseAvatarId
 * @param options.emotions
 * @returns The success result, or a failure message when the service throws.
 */
async function startReroll(options: {
  db: Kysely<DB>;
  target: { id: string; displayName: string };
  baseAvatarId: string;
  emotions: EmotionType[] | undefined;
},): Promise<CommandResult> {
  const service = new EmotionAvatarService(options.db,);
  let jobId: string;
  try {
    jobId = await service.startBatchGeneration({
      actorId: options.target.id,
      baseAvatarId: options.baseAvatarId,
      emotions: options.emotions,
      replace: true,
    },);
  } catch (error) {
    const detail = error instanceof Error
      ? error.message
      : msg("assistant.rerollEmotion.startFailed",);

    return sys("assistant.rerollEmotion.failed", { detail, },);
  }

  const { target, baseAvatarId, emotions, } = options;
  return sys("assistant.rerollEmotion.started", {
    slots: emotions ? emotions.join(", ",) : msg("assistant.rerollEmotion.allEmotions",),
    name: target.displayName,
  }, {
    action: "regenerate-emotion-avatars",
    actionPayload: { actorId: target.id, baseAvatarId, emotions: emotions ?? null, jobId, },
  },);
}

/**
 * Core /reroll-emotion logic (exported for tests).
 * @param args
 * @param ctx
 * @returns Command result with the regenerate action or an error message.
 */
export async function runRerollEmotion(args: string[], ctx: CommandContext,): Promise<CommandResult> {
  const db = ctx.db;
  if (!db) {
    return sys("assistant.rerollEmotion.noDatabase",);
  }

  const { actorToken, emotions, error, } = splitActorAndSlots(args,);
  if (error) { return sys(error,); }

  const target = await resolveTargetActor({
    db,
    chatId: ctx.chatId,
    token: actorToken,
    currentCharacterId: ctx.currentCharacter?.id,
  },);

  if (!target) {
    const detail = actorToken
      ? msg("assistant.rerollEmotion.notParticipant", { name: actorToken, },)
      : msg("assistant.rerollEmotion.noCharacter",);

    return sys("assistant.rerollEmotion.failed", { detail, },);
  }

  // Re-roll derives from an existing avatar: the actor's primary avatar
  // (route parity: character-emotion-avatars regenerate).
  const baseAvatar = await new AvatarService(db,).getAvatars(target.id,);
  const baseAvatarId = baseAvatar.find((avatar,) => avatar.isPrimary)?.id;
  if (!baseAvatarId) {
    return sys("assistant.rerollEmotion.noPrimaryAvatar", { name: target.displayName, },);
  }

  return await startReroll({ db, target, baseAvatarId, emotions, },);
}

registerCommand("reroll-emotion", async (args, ctx,): Promise<CommandResult> => {
  return await runRerollEmotion(args, ctx,);
}, { capabilities: ["write-asset", "network", "write-character",], },);
