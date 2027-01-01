// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat participant operations.
 *
 * addParticipant, markChatRead, removeParticipant, updateChatLocation,
 * updateParticipant, updateUserPersona removed 2026-08-14 — routes implement
 * inline; no external consumers of the service layer versions.
 * See git history for prior implementations.
 */
import type { Kysely, } from "kysely";
import { ActorType, AgentType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { resolveUserRole, } from "../../users/roles";
import { isChatManager, } from "./owners-core";
import type { ServiceError, } from "./types";

/** The user leg: the caller plays the character on its own participant row. */
interface UserImpersonator {
  readonly kind: "user";
  readonly actorId: string;
}

/**
 * The assistant leg: an AI participant plays the character on its own row.
 * The kind travels with the id, so no call site sniffs one out of a string.
 */
export interface AssistantImpersonator {
  readonly kind: "assistant";
  readonly actorId: string;
}

/** The participant row that carries `impersonate_actor_id`. */
type Impersonator = UserImpersonator | AssistantImpersonator;

/** Inputs of the assistant impersonation leg. */
export interface AssistantImpersonationInput {
  readonly chatId: string;
  /** The assistant participant that plays the character. */
  readonly assistant: AssistantImpersonator;
  /** The character actor to play; `null` clears. */
  readonly impersonateActorId: string | null;
  /**
   * The principal driving the assistant's turn. Its live site role is
   * resolved here from the database, never taken from the caller.
   */
  readonly principalUserId: string;
}

/**
 * Whether an actor is an assistant participant of a chat: a non-user,
 * LLM-driven actor holding a participant row — the population that drives
 * turns and can therefore hold an assistant impersonation.
 */
export async function isAssistantParticipant(
  database: Kysely<DB>,
  chatId: string,
  actorId: string,
): Promise<boolean> {
  const participant = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select("chat_participants.actor_id",)
    .where("chat_participants.chat_id", "=", chatId,)
    .where("chat_participants.actor_id", "=", actorId,)
    .where("actors.actor_type", "!=", ActorType.User,)
    .where("actors.agent_type", "!=", AgentType.None,)
    .executeTakeFirst();

  return participant !== undefined;
}

/**
 * The shared impersonation write for both legs.
 *
 * Enforces 1-per-(world+location+timeline) constraint: when setting an
 * impersonate_actor_id, checks if that actor is already being impersonated
 * by another user in a chat sharing the same world AND current_location_id
 * AND timeline_id. If the chat has no current_location_id (detached),
 * falls back to the world-level check. A chat only conflicts with chats on
 * the same timeline, so the same character in different timelines may be
 * impersonated by different users. Private/disconnected chats are exempt.
 *
 * The timeline scope is applied unconditionally: `chats.timeline_id` is
 * NOT NULL DEFAULT 'prime' (migration 048_chats_timeline_id), so a chat
 * created without a timeline is stored as 'prime' and DOES collide with an
 * explicit-'prime' chat in the same world+location. Before that default a
 * NULL timeline_id was skipped here, and because SQLite `=` never matches
 * NULL the row was invisible to this query — two users could each hold the
 * same actor at one location.
 * @param database
 * @param chatId
 * @param impersonator
 * @param impersonateActorId
 * @returns ServiceError if constraint violated, or void on success
 */
async function applyImpersonation(
  database: Kysely<DB>,
  chatId: string,
  impersonator: Impersonator,
  impersonateActorId: string | null,
): Promise<ServiceError | undefined> {
  // Check and write in one transaction: otherwise two concurrent requests
  // both pass the conflict SELECT and both write impersonate_actor_id.
  return database.transaction().execute(async (trx,) => {
    if (impersonateActorId) {
      // Look up this chat's world_id (+ location and timeline for scope)
      const chat = await trx
        .selectFrom("chats",)
        .select(["world_id", "type", "current_location_id", "timeline_id",],)
        .where("id", "=", chatId,)
        .executeTakeFirst();

      if (chat?.world_id) {
        // Check if another user already impersonates this actor in the same world
        // AND current location (when the chat has one) AND timeline. Detached
        // (no location) chats fall back to world-level scope.
        let conflictQuery = trx
          .selectFrom("chat_participants",)
          .innerJoin("chats", "chats.id", "chat_participants.chat_id",)
          .select(["chat_participants.actor_id", "chat_participants.chat_id",],)
          .where("chats.world_id", "=", chat.world_id,)
          .where("chat_participants.impersonate_actor_id", "=", impersonateActorId,)
          .where("chat_participants.actor_id", "!=", impersonator.actorId,);

        if (chat.current_location_id) {
          conflictQuery = conflictQuery
            .where("chats.current_location_id", "=", chat.current_location_id,);
        }

        conflictQuery = conflictQuery
          .where("chats.timeline_id", "=", chat.timeline_id,);

        const conflict = await conflictQuery.executeTakeFirst();

        if (conflict) {
          return {
            code: "bad_request",
            message: chat.current_location_id
              ? "This character is already being impersonated by another user at this location"
              : "This character is already being impersonated by another user in this world",
          };
        } else {
          // no conflict — proceed to update impersonation for this user
        }
      } else {
        // chat has no world_id — no cross-world conflict to check
      }
    }

    const updated = await trx
      .updateTable("chat_participants",)
      .set({ impersonate_actor_id: impersonateActorId, },)
      .where("chat_id", "=", chatId,)
      .where("actor_id", "=", impersonator.actorId,)
      .executeTakeFirst();

    // A no-op update used to be reported as success.
    if (updated.numUpdatedRows === 0n) {
      return { code: "not_found", message: "Participant row not found in this chat", };
    }

    return undefined;
  },);
}

/**
 * Update impersonation actor for a chat — the user leg: the impersonation
 * lands on the caller's own participant row.
 * @param database
 * @param chatId
 * @param userId
 * @param impersonateActorId
 * @returns ServiceError if constraint violated, or void on success
 */
export async function updateImpersonation(
  database: Kysely<DB>,
  chatId: string,
  userId: string,
  impersonateActorId: string | null,
): Promise<ServiceError | undefined> {
  // The caller must actually be a participant: the update is keyed by their
  // actor id, and a silent no-op used to report success.
  const participant = await database
    .selectFrom("chat_participants",)
    .select("actor_id",)
    .where("chat_id", "=", chatId,)
    .where("actor_id", "=", userId,)
    .executeTakeFirst();

  if (!participant) { return { code: "not_found", message: "You are not a participant of this chat", }; }

  return applyImpersonation(database, chatId, { kind: "user", actorId: userId, }, impersonateActorId,);
}

/**
 * Set or clear an ASSISTANT's impersonation — the assistant leg: the AI
 * participant named by `input.assistant` plays the character on its own row.
 *
 * Deliberately stricter than the user leg, because the row belongs to
 * another actor: the principal must hold the same authority the impersonation
 * route demands of a user (`isChatManager`), the assistant and the character
 * must both be participants of this chat, and the shared
 * 1-per-(world, location, timeline) guard still applies.
 * @param database
 * @param input
 * @returns a ServiceError when refused or in conflict, undefined once written
 */
export async function updateAssistantImpersonation(
  database: Kysely<DB>,
  input: AssistantImpersonationInput,
): Promise<ServiceError | undefined> {
  const { chatId, assistant, impersonateActorId, principalUserId, } = input;

  const userRole = await resolveUserRole(database, principalUserId,);
  if (!(await isChatManager(database, chatId, principalUserId, userRole,))) {
    return {
      code: "forbidden",
      message: "Only a chat owner or an admin can set an assistant's impersonation",
    };
  }

  if (!(await isAssistantParticipant(database, chatId, assistant.actorId,))) {
    return { code: "forbidden", message: "Actor is not an assistant participant of this chat", };
  }

  if (impersonateActorId === null) {
    return applyImpersonation(database, chatId, assistant, null,);
  }

  if (impersonateActorId === assistant.actorId) {
    return { code: "bad_request", message: "An assistant cannot impersonate itself", };
  }

  const character = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select("chat_participants.actor_id",)
    .where("chat_participants.chat_id", "=", chatId,)
    .where("chat_participants.actor_id", "=", impersonateActorId,)
    .where("actors.actor_type", "=", ActorType.Character,)
    .executeTakeFirst();

  if (!character) {
    return { code: "not_found", message: "Character is not a participant of this chat", };
  }

  return applyImpersonation(database, chatId, assistant, impersonateActorId,);
}
