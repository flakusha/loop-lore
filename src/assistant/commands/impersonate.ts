// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/commands/impersonate.ts
//
// /impersonate — SillyTavern-style impersonation with character selector.
//
// Two legs share this command. When the caller is a user (or no DB context
// is available, as in unit tests), the historical frontend-action result is
// returned unchanged and the browser drives the user leg. When the caller
// actor is an assistant participant of the chat, the write lands server-side
// through the same participants service the impersonate route uses for the
// assistant leg (`updateAssistantImpersonation`), under the server-issued
// principal driving the turn — never a caller-asserted identity.

import type { Kysely, } from "kysely";
import {
  isAssistantParticipant,
  updateAssistantImpersonation,
} from "../../chat/service/participants";
import { ActorType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { type CommandContext, type CommandResult, registerCommand, } from "./registry";

/**
 * The historical result the frontend dispatch acts on (user leg).
 * @param args
 * @param usageMsg
 * @returns string
 */
function buildImpersonateResult(args: string[], usageMsg: string,): CommandResult {
  if (args.length === 0) {
    return {
      systemMessage: usageMsg,
      action: "impersonate-toggle",
      actionPayload: { mode: "toggle", },
      handled: true,
    };
  }

  const target = args.join(" ",).toLowerCase();
  if (target === "off" || target === "stop") {
    return {
      systemMessage: "Stopped impersonating.",
      action: "impersonate-toggle",
      actionPayload: { mode: "off", },
      handled: true,
    };
  }

  return {
    systemMessage: `Impersonating as "${args.join(" ",)}"...`,
    action: "impersonate-select",
    actionPayload: { characterName: args.join(" ",), },
    handled: true,
  };
}

/** A character participant resolvable by display name. */
interface CharacterParticipant {
  readonly actorId: string;
  readonly displayName: string;
}

/**
 * Resolve a character participant of the chat by display name
 * (case-insensitive), mirroring the frontend `/impersonate-select` lookup.
 * @param database
 * @param chatId
 * @param name
 * @returns the participant, or undefined when no character participant matches
 */
async function resolveCharacterParticipant(
  database: Kysely<DB>,
  chatId: string,
  name: string,
): Promise<CharacterParticipant | undefined> {
  const rows = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select(["chat_participants.actor_id as actorId", "actors.display_name as displayName",],)
    .where("chat_participants.chat_id", "=", chatId,)
    .where("actors.actor_type", "=", ActorType.Character,)
    .execute();

  const wanted = name.toLowerCase();
  return rows.find((row,) => row.displayName.toLowerCase() === wanted);
}

/**
 * The assistant leg: the calling assistant actor plays (or stops playing)
 * the named character on its own participant row, under the principal that
 * drives its turn. Refusals surface as a handled system message and write
 * nothing.
 * @param database
 * @param ctx
 * @param assistantActorId
 * @param args
 * @param usageMsg
 * @returns the handled command result
 */
async function runAssistantImpersonation(
  database: Kysely<DB>,
  ctx: CommandContext,
  assistantActorId: string,
  args: string[],
  usageMsg: string,
): Promise<CommandResult> {
  const principalUserId = ctx.principal?.userId ?? null;
  if (!principalUserId) {
    return {
      systemMessage:
        "**Impersonation refused:** an assistant impersonation needs the principal driving the turn, and none was resolved.",
      handled: true,
    };
  }

  if (args.length === 0) {
    return { systemMessage: usageMsg, handled: true, };
  }

  const target = args.join(" ",);
  let impersonateActorId: string | null;
  let successMessage: string;

  if (target.toLowerCase() === "off" || target.toLowerCase() === "stop") {
    impersonateActorId = null;
    successMessage = "Stopped impersonating.";
  } else {
    const character = await resolveCharacterParticipant(database, ctx.chatId, target,);
    if (!character) {
      return {
        systemMessage: `**Impersonation refused:** character "${target}" is not a participant of this chat.`,
        handled: true,
      };
    }

    impersonateActorId = character.actorId;
    successMessage = `Impersonating as "${character.displayName}"...`;
  }

  const error = await updateAssistantImpersonation(database, {
    chatId: ctx.chatId,
    assistant: { kind: "assistant", actorId: assistantActorId, },
    impersonateActorId,
    principalUserId,
  },);

  if (error) {
    return { systemMessage: `**Impersonation refused:** ${error.message}`, handled: true, };
  }

  return { systemMessage: successMessage, handled: true, };
}

/**
 * Dispatch one `/impersonate` (or `/char`) invocation: the assistant leg
 * when the caller actor is an assistant participant, the legacy frontend
 * action otherwise. Contexts without a DB (unit tests) keep the legacy
 * synchronous result.
 * @param args
 * @param ctx
 * @param usageMsg
 * @returns the command result, or a promise of it on the DB-backed path
 */
function runImpersonate(
  args: string[],
  ctx: CommandContext,
  usageMsg: string,
): CommandResult | Promise<CommandResult> {
  const database = ctx.db;
  // The dispatch builds the context with the calling actor's id as `userId`.
  const callerActorId = ctx.userId;
  if (!database || !callerActorId) {
    return buildImpersonateResult(args, usageMsg,);
  }

  return (async (): Promise<CommandResult> => {
    if (!(await isAssistantParticipant(database, ctx.chatId, callerActorId,))) {
      return buildImpersonateResult(args, usageMsg,);
    }

    return runAssistantImpersonation(database, ctx, callerActorId, args, usageMsg,);
  })();
}

registerCommand("impersonate", (args, ctx,): CommandResult | Promise<CommandResult> => {
  return runImpersonate(
    args,
    ctx,
    "Usage: /impersonate <character_name> — play as a character. /impersonate off — stop impersonating.",
  );
}, { capabilities: ["write-chat", "read-character",], },);

registerCommand("char", (args, ctx,): CommandResult | Promise<CommandResult> => {
  return runImpersonate(args, ctx, "Usage: /char <character_name> — alias for /impersonate. /char off — stop.",);
}, { capabilities: ["write-chat", "read-character",], },);
