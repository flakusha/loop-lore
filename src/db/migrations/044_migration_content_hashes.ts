// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 044_migration_content_hashes — content-hash ledger for applied migrations
 * (DB-1). `migration_hashes` stores the SHA-256 of each migration file's
 * bytes alongside the name recorded in `kysely_migration`, so boot can detect
 * edited or renumbered migration files. Existing applied rows are backfilled
 * here with the CURRENT file hash: they are trusted as-applied, so drift that
 * predates this migration is not flagged retroactively.
 */
import { type Kysely, sql, } from "kysely";
import { createHash, } from "node:crypto";
import { readFileSync, } from "node:fs";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .createTable("migration_hashes",)
    .addColumn("name", "text", (col,) => col.primaryKey(),)
    .addColumn("hash", "text", (col,) => col.notNull(),)
    .execute();

  // Backfill: trust already-applied migrations as-applied. When the migration
  // runs outside the Migrator (schema-oracle tests apply `up()` on a fresh
  // in-memory DB), `kysely_migration` does not exist and there is nothing to
  // backfill — skip rather than fail.
  let applied: Array<{ name: string }>;
  try {
    ({ rows: applied, } = await sql<{ name: string }>`select name from kysely_migration`.execute(database,));
  } catch {
    return;
  }

  for (const row of applied) {
    const file = new URL(`./${row.name}.ts`, import.meta.url,);
    const hash = createHash("sha256",).update(readFileSync(file,),).digest("hex",);
    await sql`insert into migration_hashes (name, hash) values (${row.name}, ${hash})`.execute(database,);
  }
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.dropTable("migration_hashes",).execute();
}
