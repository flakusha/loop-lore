// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, Transaction, } from "kysely";
import type { DB, } from "../../../db/schema";
import { emitPluginEvent, } from "../../../plugins/event-bus";
import { registry, } from "../../../plugins/registry";
import { removeMemoryAnnotationsForChat, } from "../../proactive/annotations";
/**
 * Delete every row that belongs to the given chats, in FK-safe order.
 *
 * `chats`, `messages` and `story_turns` are referenced by NO ACTION foreign
 * keys from tables no `on delete cascade` covers (`interaction_logs`,
 * `game_states`, `rpg_questions`, `chat_branches`, `branch_merges`,
 * `branch_merge_sources`, `whitenotes`, `world_states`), so those rows must
 * go first or the parent delete raises "FOREIGN KEY constraint failed".
 * `asset_links` is polymorphic (no FK at all): its rows are removed here so a
 * deleted chat/message/memory stops pinning its assets forever.
 *
 * Shared by {@link deleteChat} and `batchDeleteChats` so the two cascades
 * cannot drift apart again.
 * @param trx - open transaction (the caller owns commit/rollback)
 * @param chatIds - chats to delete; must be non-empty
 * @throws {Error} when a child delete or the chat delete fails (caller rolls back)
 */
export async function deleteChatRows(trx: Transaction<DB>, chatIds: string[],): Promise<void> {
  const messageIds = trx.selectFrom("messages",).select("id",).where("chat_id", "in", chatIds,);
  const turnIds = trx.selectFrom("story_turns",).select("id",).where("chat_id", "in", chatIds,);
  const memoryIds = trx.selectFrom("actor_memories",).select("id",).where("source_chat_id", "in", chatIds,);

  // NO ACTION FK children first.
  await trx.deleteFrom("interaction_logs",).where("chat_id", "in", chatIds,).execute();
  await trx.deleteFrom("game_states",).where("chat_id", "in", chatIds,).execute();
  await trx.deleteFrom("rpg_questions",).where("chat_id", "in", chatIds,).execute();
  await trx.deleteFrom("chat_branches",).where("chat_id", "in", chatIds,).execute();
  await trx
    .deleteFrom("world_states",)
    .where((eb,) =>
      eb.or([
        eb("trigger_message_id", "in", messageIds,),
        eb("trigger_turn_id", "in", turnIds,),
      ],)
    )
    .execute();

  await trx.deleteFrom("generation_attempts",).where("chat_id", "in", chatIds,).execute();
  await trx.deleteFrom("story_turns",).where("chat_id", "in", chatIds,).execute();
  await trx.deleteFrom("quest_progress",).where("chat_id", "in", chatIds,).execute();
  await trx.deleteFrom("synthetic_data",).where("chat_id", "in", chatIds,).execute();
  await trx.deleteFrom("branch_merge_sources",).where("tip_message_id", "in", messageIds,).execute();
  await trx.deleteFrom("branch_merges",).where("chat_id", "in", chatIds,).execute();
  await trx.deleteFrom("whitenotes",).where("message_id", "in", messageIds,).execute();

  // Polymorphic asset links: no FK cascades these references.
  await trx
    .deleteFrom("asset_links",)
    .where("entity_type", "=", "chat",)
    .where("entity_id", "in", chatIds,)
    .execute();

  await trx
    .deleteFrom("asset_links",)
    .where("entity_type", "=", "message",)
    .where("entity_id", "in", messageIds,)
    .execute();

  await trx
    .deleteFrom("asset_links",)
    .where("entity_type", "=", "memory",)
    .where("entity_id", "in", memoryIds,)
    .execute();

// hint: Logic changed on both sides. Requires understanding intent of each change.
  // RAG scope teardown (Y-2/B2): FK-free scope column; chunks/embeddings/
  // FTS follow via cascade + triggers (053_rag_chunks).
  await trx.deleteFrom("rag_documents",).where("scope_chat_id", "in", chatIds,).execute();

  await trx.deleteFrom("actor_memories",).where("source_chat_id", "in", chatIds,).execute();
  await trx.deleteFrom("messages",).where("chat_id", "in", chatIds,).execute();
  await trx.deleteFrom("chat_participants",).where("chat_id", "in", chatIds,).execute();
  // Party lineage: `chats.parent_chat_id` is a NO ACTION self-reference, so a
  // child chat would otherwise block its parent delete. Sever the link and
  // keep the child chat (its own rows are untouched).
  await trx.updateTable("chats",).set({ parent_chat_id: null, },).where("parent_chat_id", "in", chatIds,).execute();
  await trx.deleteFrom("chats",).where("id", "in", chatIds,).execute();
}

/**
 * Delete a chat and all its related data (cascade).
 *
 * Wraps the cascade in a single `db.transaction().execute()` so a mid-flight
 * failure rolls back every child table. The child-table set lives in
 * {@link deleteChatRows}.
 * Task: TASK-deletechat-runs-9-sequential-deletes-without-transaction-orp.
 * @param database
 * @param chatId
 * @returns {Promise<void>}
 * @throws {Error} when the cascade fails; the transaction rolls back and the chat survives
 */
export async function deleteChat(database: Kysely<DB>, chatId: string,): Promise<void> {
  await database.transaction().execute(async (trx,) => {
    await deleteChatRows(trx, [chatId,],);
  },);

  // In-memory note/quest annotations are process-local, not in the
  // transaction; shadow_notes rows cascade via FK. Safe after commit.
  removeMemoryAnnotationsForChat(chatId,);

  // FEAT-048: emit chat.deleted after the cascade completes so plugins see
  // the canonical post-delete state. Per-handler errors do not affect outcome.
  await emitPluginEvent(registry.getAllEventHandlers(), "chat.deleted", { chatId, },);
}
