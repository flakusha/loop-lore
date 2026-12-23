// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 067_user_email_unique — one account per email address.
 *
 * `users.email` is lookup identity for account mail (verification/reset),
 * so duplicate addresses made that lookup arbitrary. Existing duplicates
 * are deduped deterministically before the index: the earliest row per
 * email (lowest rowid) keeps the address, later rows have their email
 * NULLed — accounts are preserved, only the duplicated address is dropped.
 * NULL emails stay unlimited via the partial index.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await sql`
    UPDATE "users" SET "email" = NULL
    WHERE "email" IS NOT NULL AND "rowid" NOT IN (
      SELECT MIN("rowid") FROM "users"
      WHERE "email" IS NOT NULL GROUP BY "email"
    )
  `.execute(database,);

  await sql`CREATE UNIQUE INDEX "uq_users_email" ON "users" ("email") WHERE "email" IS NOT NULL`
    .execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS "uq_users_email"`.execute(database,);
}
