// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Prompt-participant query shared by every route that feeds
 * `params.groupParticipantIds` into the prompt assembler: other non-user
 * actors in a group chat, excluding the generating actor.
 */
import type { Kysely, } from "kysely";
import { ActorType, } from "../../db/enums";
import type { DB, } from "../../db/schema";

/**
 * Load the other non-user participant actor IDs for a group chat.
 * @param database - Kysely db handle
 * @param chatId - Target chat
 * @param actorId - Generating actor (excluded from the result)
 * @param isGroupChat - Chat-type gate; non-group chats return undefined
 * @returns Actor IDs for the other non-user participants, or undefined when
 *   the chat is not a group chat.
 */
export async function loadGroupParticipantIds(
  database: Kysely<DB>,
  chatId: string,
  actorId: string,
  isGroupChat: boolean,
): Promise<string[] | undefined> {
  if (!isGroupChat) { return undefined; }

  const rows = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select("chat_participants.actor_id",)
    .where("chat_participants.chat_id", "=", chatId,)
    .where("actors.actor_type", "<>", ActorType.User,)
    .where("chat_participants.actor_id", "<>", actorId,)
    .execute();

  return rows.map((row,) => row.actor_id);
}
