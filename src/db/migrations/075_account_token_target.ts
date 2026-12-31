// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 075_account_token_target — bind an account token to its destination
 * address. Nullable: verify/reset tokens derive their target from the user
 * row email at request time, while change_email tokens must carry the
 * pending new address until confirmation swaps users.email.
 */
import type { Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("account_tokens",)
    .addColumn("target", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("account_tokens",)
    .dropColumn("target",)
    .execute();
}
