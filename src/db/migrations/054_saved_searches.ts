// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 054_saved_searches — per-user saved chat searches.
 *
 * One row per saved search. `chat_id` is the optional chat scope (NULL = the
 * search applies in every chat); `filters` is the chat-list filter snapshot as
 * JSON (NULL = query only). Rows are private to `user_id`.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("saved_searches",)
    .addColumn("id", "text", (col,) => col.primaryKey(),)
    .addColumn("user_id", "text", (col,) => col.notNull().references("users.id",).onDelete("cascade",),)
    // chat_id is a scope, not an owner: deleting the chat deletes its scoped
    // searches (CASCADE) instead of silently promoting them to global.
    .addColumn("chat_id", "text", (col,) => col.references("chats.id",).onDelete("cascade",),)
    .addColumn("name", "text", (col,) => col.notNull(),)
    .addColumn("query", "text", (col,) => col.defaultTo("",).notNull(),)
    .addColumn("filters", "text",)
    .addColumn("created_at", "text", (col,) => col.defaultTo(sql`(datetime('now'))`,).notNull(),)
    .addColumn("updated_at", "text", (col,) => col.defaultTo(sql`(datetime('now'))`,).notNull(),)
    .execute();

  await sql`CREATE INDEX "idx_saved_searches_user_id" on "saved_searches" ("user_id")`.execute(database,);
  await sql`CREATE INDEX "idx_saved_searches_user_chat" on "saved_searches" ("user_id", "chat_id")`
    .execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.dropTable("saved_searches",).execute();
}
