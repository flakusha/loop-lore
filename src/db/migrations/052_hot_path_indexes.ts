// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 052_hot_path_indexes — cover the per-turn read paths the index audit proved
 * were sorting or scanning: turn-skip guards/counts and skip-cooldown selection
 * (messages), prompt-assembly budgeting and harness recall (actor_memories),
 * and injection history (memory_audit_log). The audit expression index is
 * partial: only `inject` rows are ever queried by chat id.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await sql`CREATE INDEX IF NOT EXISTS idx_messages_chat_actor ON messages (chat_id, actor_id)`
    .execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_messages_chat_content_type ON messages (chat_id, content_type)`
    .execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_actor_memories_actor_importance ON actor_memories (actor_id, importance DESC)`
    .execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_actor_memories_actor_source_chat_created
    ON actor_memories (actor_id, source_chat_id, created_at DESC)`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_memory_audit_log_inject_chat
    ON memory_audit_log (json_extract(details, '$.chatId'), created_at DESC)
    WHERE action = 'inject'`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS idx_memory_audit_log_inject_chat`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_actor_memories_actor_source_chat_created`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_actor_memories_actor_importance`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_messages_chat_content_type`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_messages_chat_actor`.execute(database,);
}
