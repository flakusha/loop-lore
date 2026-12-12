// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared first-participant actor lookup for the VN generation routes: the
 * character actor a generation targets (same query the generation helpers
 * use to anchor prompt assembly).
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";

/**
 * @param database
 * @param chatId
 * @returns the first chat-participant actor id, or `""` when the chat has none
 */
export async function firstChatActorId(
  database: Kysely<DB>,
  chatId: string,
): Promise<string> {
  const firstParticipant = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .where("chat_participants.chat_id", "=", chatId,)
    .select("actors.id",)
    .limit(1,)
    .executeTakeFirst();

  return firstParticipant?.id ?? "";
}
