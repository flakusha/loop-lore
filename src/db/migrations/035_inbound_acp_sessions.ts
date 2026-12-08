// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 035_inbound_acp_sessions — the inbound ACP agent's sessions survive the
 * stdio process that created them.
 *
 * `owner_key` is derived ONLY from the server-resolved facade principal
 * (kind + userId + credentialId); a wire `sessionId`, `principalId` or any
 * other client-supplied identity can never scope a row. The extra directory
 * list is JSON text — one column, no second table for a bounded string list.
 *
 * No FK on chat_id: session/new accepts the chat name the Studio client
 * names and a bad id fails at `chat.send` as before, not at insert time.
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("acp_sessions",)
    .addColumn("id", "text", (col,) => col.notNull().primaryKey(),)
    .addColumn("owner_key", "text", (col,) => col.notNull(),)
    .addColumn("chat_id", "text", (col,) => col.notNull(),)
    .addColumn("cwd", "text",)
    .addColumn("additional_directories", "text", (col,) => col.notNull(),)
    .addColumn("mode_id", "text",)
    .addColumn("model_id", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.dropTable("acp_sessions",).execute();
}
