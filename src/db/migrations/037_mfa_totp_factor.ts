// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 037_mfa_totp_factor — TOTP authenticator factor state and one-time
 * recovery codes.
 *
 * `auth_factors` stays the one-row-per-factor registry: a TOTP row carries
 * its sealed shared secret in `totp_secret_encrypted` (the versioned
 * AES-GCM envelope from packages/core/src/crypto/byok.ts, never plaintext)
 * and the highest time step it already accepted in `totp_last_step`, which
 * is what refuses a replayed code. Both columns are NULL for every other
 * factor kind.
 *
 * Recovery codes back a single TOTP factor. Only the SHA-256 digest of a
 * code is stored — the same convention as `account_tokens.token_hash` — and
 * the partial unique index keeps a code single-use under concurrency.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  // One ADD COLUMN per alterTable — SQLite does not support multi-column ALTER TABLE.
  await database.schema
    .alterTable("auth_factors",)
    .addColumn("totp_secret_encrypted", "text",)
    .execute();

  await database.schema
    .alterTable("auth_factors",)
    .addColumn("totp_last_step", "integer",)
    .execute();

  await database.schema
    .createTable("auth_recovery_codes",)
    .addColumn("id", "text", (col,) => col.primaryKey(),)
    .addColumn("user_id", "text", (col,) => col.notNull().references("users.id",).onDelete("cascade",),)
    .addColumn("factor_id", "text", (col,) => col.notNull().references("auth_factors.id",).onDelete("cascade",),)
    .addColumn("code_hash", "text", (col,) => col.notNull(),)
    .addColumn("created_at", "integer", (col,) => col.notNull(),)
    .addColumn("used_at", "integer",)
    .execute();

  await sql`CREATE UNIQUE INDEX uq_auth_recovery_codes_open
    ON auth_recovery_codes (factor_id, code_hash)
    WHERE used_at IS NULL`.execute(database,);

  await sql`CREATE INDEX idx_auth_recovery_codes_factor
    ON auth_recovery_codes (factor_id, used_at)`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.dropTable("auth_recovery_codes",).execute();

  await database.schema
    .alterTable("auth_factors",)
    .dropColumn("totp_last_step",)
    .execute();

  await database.schema
    .alterTable("auth_factors",)
    .dropColumn("totp_secret_encrypted",)
    .execute();
}
