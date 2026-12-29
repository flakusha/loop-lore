// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 024_account_email_verification — store account email/verification state and
 * single-use, expiring account tokens for email verification and password
 * reset. Existing users keep NULL email and stay unverified. Tokens carry a
 * delivery channel (email|matrix|telegram|other, default email) so verification
 * can be consumed over any bound channel.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  // One ADD COLUMN per alterTable — SQLite does not support multi-column ALTER TABLE.
  await database.schema
    .alterTable("users",)
    .addColumn("email", "text",)
    .execute();

  await database.schema
    .alterTable("users",)
    .addColumn("email_verified_at", "integer",)
    .execute();

  await database.schema
    .createTable("account_tokens",)
    .addColumn("id", "text", (col,) => col.primaryKey(),)
    .addColumn("user_id", "text", (col,) => col.notNull().references("users.id",).onDelete("cascade",),)
    .addColumn("purpose", "text", (col,) => col.notNull(),)
    .addColumn("token_hash", "text", (col,) => col.notNull(),)
    .addColumn("expires_at", "integer", (col,) => col.notNull(),)
    .addColumn("consumed_at", "integer",)
    .addColumn("created_at", "integer", (col,) => col.notNull(),)
    .execute();

  await sql`CREATE INDEX idx_account_tokens_lookup
    ON account_tokens (token_hash, purpose, consumed_at)`.execute(database,);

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

  await database.schema.dropTable("account_tokens",).execute();

  await database.schema
    .alterTable("users",)
    .dropColumn("email_verified_at",)
    .execute();

  await database.schema
    .alterTable("users",)
    .dropColumn("email",)
    .execute();
}
