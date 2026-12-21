// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 061_hot_path_queue_and_message_indexes — composite indexes for the hot
 * paths the index audit proved were sorting or scanning:
 * - harness queue claim orders queued turns by priority DESC, created_at,
 *   id (queue-store.ts claimNextQueuedTurn); the existing
 *   idx_harness_queue_turns_status(status, created_at) cannot satisfy the
 *   priority order, and idx_harness_queue_turns_profile_status(profile,
 *   status) already serves the running-profile NOT EXISTS lookup, so no
 *   partial running-profile index is added.
 * - interrupted-turn recovery filters running rows by owner_slug
 *   (queue-store-reads.ts listInterruptedTurns).
 * - message listing filters chat_id + visibility and orders by created_at,
 *   and variant/sibling reads filter parent_id + chat_id + visibility and
 *   order by swipe_index, created_at (chat/service/read.ts).
 * - chat branch listing, scheduled-message listing and reminder listing
 *   filter by chat_id/user_id and order by created_at/send_at/remind_at.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await sql`CREATE INDEX IF NOT EXISTS idx_harness_queue_turns_status_priority
    ON harness_queue_turns (status, priority DESC, created_at ASC, id ASC)`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_harness_queue_turns_status_owner
    ON harness_queue_turns (status, owner_slug)`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_messages_chat_visibility_created
    ON messages (chat_id, visibility, created_at)`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_messages_parent_chat_visibility_swipe_created
    ON messages (parent_id, chat_id, visibility, swipe_index, created_at)`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_chat_branches_chat_created
    ON chat_branches (chat_id, created_at, id)`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_scheduled_messages_chat_send
    ON scheduled_messages (chat_id, send_at)`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_message_reminders_user_remind
    ON message_reminders (user_id, remind_at)`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS idx_message_reminders_user_remind`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_scheduled_messages_chat_send`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_chat_branches_chat_created`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_messages_parent_chat_visibility_swipe_created`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_messages_chat_visibility_created`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_harness_queue_turns_status_owner`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_harness_queue_turns_status_priority`.execute(database,);
}
