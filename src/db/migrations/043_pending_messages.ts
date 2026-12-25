// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 043_pending_messages — durable half of an inline ask_user question.
 *
 * The in-memory AskUserContract stays the runtime source of truth; this table
 * only lets a parked question survive a process restart. One row per chat,
 * deleted when the question is answered or dismissed.
 */
import type { Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("pending_messages",)
    .addColumn("chat_id", "text", (col,) => col.primaryKey(),)
    .addColumn("ask_id", "text", (col,) => col.notNull(),)
    .addColumn("question", "text", (col,) => col.notNull(),)
    .addColumn("attempt_id", "text",)
    .addColumn("created_at", "text", (col,) => col.notNull(),)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.dropTable("pending_messages",).execute();
}
