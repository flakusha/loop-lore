// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat migration carry: memory.
 *
 * Copies `actor_memories` rows whose `source_chat_id` points at the source
 * chat into the migrated chat.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";

/** Rows per multi-row insert; matches the repo's 500-row batch policy. */
const CARRY_INSERT_CHUNK = 500;

// ── Carry memory ───────────────────────────────────────────────

/**
 * Carry memory (actor_memories whose source_chat_id points at this chat).
 * @param database
 * @param sourceChatId
 * @param newChatId
 * @returns {Promise<void>}
 */
export async function carryMemory(
  database: Kysely<DB>,
  sourceChatId: string,
  newChatId: string,
): Promise<void> {
  const memories = await database
    .selectFrom("actor_memories",)
    .selectAll()
    .where("source_chat_id", "=", sourceChatId,)
    .execute();

  const memoryRows = memories.map((m,) => ({
    id: crypto.randomUUID(),
    actor_id: m.actor_id,
    source_chat_id: newChatId,
    content: m.content,
    memory_type: m.memory_type,
    confidence: m.confidence,
    importance: m.importance,
    keywords: m.keywords,
    created_at: m.created_at,
    updated_at: m.updated_at,
    expires_at: m.expires_at,
    decay_rate: m.decay_rate,
    strength: m.strength,
    last_accessed_at: m.last_accessed_at,
    source_message_id: m.source_message_id,
    context: m.context,
    world_id: m.world_id,
    user_id: m.user_id,
    scope: m.scope,
    pinned: m.pinned,
    privacy: m.privacy,
    review_status: m.review_status,
    shareability: m.shareability,
    source_message_ids: m.source_message_ids,
    source_chat_ids: m.source_chat_ids,
    extraction_kind: m.extraction_kind,
    context_window_start: m.context_window_start,
    context_window_end: m.context_window_end,
    emotion_impact: m.emotion_impact,
    timeline_id: m.timeline_id,
  }));

  for (let i = 0; i < memoryRows.length; i += CARRY_INSERT_CHUNK) {
    await database
      .insertInto("actor_memories",)
      .values(memoryRows.slice(i, i + CARRY_INSERT_CHUNK,),)
      .execute();
  }
}
