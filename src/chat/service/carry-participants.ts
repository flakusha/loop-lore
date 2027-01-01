// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat migration carry: participants.
 *
 * Copies `chat_participants` rows from the source chat to the migrated chat.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";

/** Rows per multi-row insert; matches the repo's 500-row batch policy. */
const CARRY_INSERT_CHUNK = 500;

// ── Carry participants ────────────────────────────────────────

/**
 * Copy chat participants from the source chat to the new migrated chat.
 * @param database
 * @param sourceChatId
 * @param newChatId
 * @returns {Promise<void>}
 */
export async function carryParticipants(
  database: Kysely<DB>,
  sourceChatId: string,
  newChatId: string,
): Promise<void> {
  const participants = await database
    .selectFrom("chat_participants",)
    .selectAll()
    .where("chat_id", "=", sourceChatId,)
    .execute();

  const participantRows = participants.map((p,) => ({
    chat_id: newChatId,
    actor_id: p.actor_id,
    role_in_chat: p.role_in_chat,
    persona_id: p.persona_id,
    impersonate_actor_id: p.impersonate_actor_id,
  }));

  for (let i = 0; i < participantRows.length; i += CARRY_INSERT_CHUNK) {
    await database
      .insertInto("chat_participants",)
      .values(participantRows.slice(i, i + CARRY_INSERT_CHUNK,),)
      .execute();
  }
}
