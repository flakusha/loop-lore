// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Batch chat operations ────────────────────────────────────
import { type ExpressionBuilder, type Kysely, sql, } from "kysely";
import type { DB, } from "../../db/schema";

/**
 * Owned-chat filter shared by the batch helpers: chats where `userId` has a
 * `chat_owners` row (the owners set — epic-chat-multi-ownership).
 * @param eb
 * @param userId
 */
function ownedByUser(eb: ExpressionBuilder<DB, "chats">, userId: string,) {
  return eb.exists(
    eb
      .selectFrom("chat_owners",)
      .select("user_id",)
      .whereRef("chat_owners.chat_id", "=", "chats.id",)
      .where("chat_owners.user_id", "=", userId,),
  );
}

// Same 500-id bind-variable policy bound as history-search.ts MAX_CHAIN_IDS.
const MAX_BATCH_DELETE_IDS = 500;

/**
 * Batch archive chats owned by a user.
 * @param database
 * @param chatIds
 * @param userId
 * @returns IDs of archived chats
 */
export async function batchArchiveChats(
  database: Kysely<DB>,
  chatIds: string[],
  userId: string,
): Promise<string[]> {
  const owned = await database
    .selectFrom("chats",)
    .select("id",)
    .where("id", "in", chatIds,)
    .where((eb,) => ownedByUser(eb, userId,))
    .orderBy(sql`rowid`,)
    .execute();

  const ownedIds = Array.from(owned, (c,) => c.id,);
  if (ownedIds.length === 0) { return []; }

  await database
    .updateTable("chats",)
    .set({ is_pinned: "archived", updated_at: new Date().toISOString(), },)
    .where("id", "in", ownedIds,)
    .execute();

  return ownedIds;
}

/**
 * Batch delete chats owned by a user.
 * @param database
 * @param chatIds
 * @param userId
 * @returns Number of deleted chats
 */
export async function batchDeleteChats(
  database: Kysely<DB>,
  chatIds: string[],
  userId: string,
): Promise<number> {
  const owned = await database
    .selectFrom("chats",)
    .select("id",)
    .where("id", "in", chatIds,)
    .where((eb,) => ownedByUser(eb, userId,))
    .execute();

  const ownedIds = Array.from(owned, (c,) => c.id,);
  if (ownedIds.length === 0) { return 0; }

  // Wrap the 7 child-table deletes + parent-chat delete in a single
  // transaction so a mid-failure rolls back cleanly. Without the
  // transaction wrapper, a partial failure (FK violation, DB down,
  // schema mismatch) leaves orphaned messages / participants /
  // generation_attempts attached to chats that no longer exist.
  // BUG-batch-chat-delete-lacks-transaction-orphaned-rows-on-partial.
  await database.transaction().execute(async (trx,) => {
    for (let i = 0; i < ownedIds.length; i += MAX_BATCH_DELETE_IDS) {
      const chunk = ownedIds.slice(i, i + MAX_BATCH_DELETE_IDS,);
      await trx.deleteFrom("generation_attempts",).where("chat_id", "in", chunk,).execute();
      await trx.deleteFrom("messages",).where("chat_id", "in", chunk,).execute();
      await trx.deleteFrom("chat_participants",).where("chat_id", "in", chunk,).execute();
      await trx.deleteFrom("story_turns",).where("chat_id", "in", chunk,).execute();
      await trx.deleteFrom("quest_progress",).where("chat_id", "in", chunk,).execute();
      await trx.deleteFrom("synthetic_data",).where("chat_id", "in", chunk,).execute();
      await trx.deleteFrom("actor_memories",).where("source_chat_id", "in", chunk,).execute();
    }

    for (let i = 0; i < ownedIds.length; i += MAX_BATCH_DELETE_IDS) {
      await trx.deleteFrom("chats",).where("id", "in", ownedIds.slice(i, i + MAX_BATCH_DELETE_IDS,),).execute();
    }
  },);

  // Every owned chat deleted or the transaction rolled back — the committed
  // count is the owned set (previously fell off the end returning undefined
  // against the declared Promise<number>; TS2366).
  return ownedIds.length;
}

/**
 * Batch export chats with messages, participants, and actors.
 * @param database
 * @param chatIds
 * @param userId
 * @returns void
 */
export async function batchExportChats(
  database: Kysely<DB>,
  chatIds: string[],
  userId: string,
): Promise<Record<string, unknown>[] | null> {
  const owned = await database
    .selectFrom("chats",)
    .select("id",)
    .where("id", "in", chatIds,)
    .where((eb,) => ownedByUser(eb, userId,))
    .orderBy(sql`rowid`,)
    .execute();

  if (owned.length === 0) { return null; }

  // Pre-fetch messages and participants for all owned chats in two batch queries.
  // Avoids N+1: previously 2 queries per chat.
  const ownedIds = Array.from(owned, (c,) => c.id,);
  const allMessages = await database
    .selectFrom("messages",)
    .selectAll()
    .where("chat_id", "in", ownedIds,)
    .orderBy("chat_id",)
    .orderBy("created_at", "asc",)
    .execute();

  const allParticipants = await database
    .selectFrom("chat_participants",)
    .selectAll()
    .where("chat_id", "in", ownedIds,)
    .execute();

  // Partition in-memory by chat_id. Preserve the chat order from `owned` so
  // callers see a stable export sequence.
  const messagesByChat = new Map<string, unknown[]>();
  for (const m of allMessages as { chat_id: string }[]) {
    const list = messagesByChat.get(m.chat_id,);
    if (list) {
      list.push(m,);
    } else {
      messagesByChat.set(m.chat_id, [m,],);
    }
  }

  const participantsByChat = new Map<string, unknown[]>();
  for (const p of allParticipants as { chat_id: string }[]) {
    const list = participantsByChat.get(p.chat_id,);
    if (list) {
      list.push(p,);
    } else {
      participantsByChat.set(p.chat_id, [p,],);
    }
  }

  const exports: { chat: (typeof owned)[number]; messages: unknown[]; participants: unknown[] }[] = [];
  for (const chat of owned) {
    exports.push({
      chat,
      messages: messagesByChat.get(chat.id,) ?? [],
      participants: participantsByChat.get(chat.id,) ?? [],
    },);
  }

  return exports;
}
