// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 046_chat_author_note - per-chat Author's Note override.
 *
 * `chats.author_note` beats the actor's `post_history_instructions` for the
 * author-note prompt section; NULL (or blank) keeps the actor default, so
 * clearing the override restores it. A distinct column rather than a reuse of
 * `prompt_override` / `custom_instructions`: those feed different sections and
 * reusing one would couple "clear the note" to unrelated prompt behavior.
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("chats",)
    .addColumn("author_note", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("chats",)
    .dropColumn("author_note",)
    .execute();
}
