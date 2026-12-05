// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 025_account_token_channel — route account tokens over any delivery channel
 * (email|matrix|telegram|other). Existing rows keep the email default, so the
 * 024 email flow is unchanged; verification consumes by token, never by
 * channel, so a code delivered over any bound channel verifies.
 */
import type { Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("account_tokens",)
    .addColumn("channel", "text", (col,) => col.notNull().defaultTo("email",),)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("account_tokens",)
    .dropColumn("channel",)
    .execute();
}
