// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/db/migration-hash.ts — content-hash ledger for applied schema
// migrations (DB-1). `kysely_migration` records applied migration NAMES only,
// so an edited or renumbered migration file is invisible to the stale-name
// guard. `migration_hashes` records a SHA-256 of each migration FILE's bytes
// at apply time (chosen over hashing parsed up/down source text: file bytes
// are cheaper and stable regardless of export shape).

import { type Kysely, sql, } from "kysely";
import { createHash, } from "node:crypto";
import { readFileSync, } from "node:fs";
import path from "node:path";
import { getLogger, } from "../logger";

/** Rows of the `migration_hashes` table (queried via the sql template — a
 * migration-bookkeeping table, like `kysely_migration`, not a domain table). */
interface MigrationHashRow {
  name: string;
  hash: string;
}

/**
 * SHA-256 (hex) of a migration file's bytes.
 * @param name - migration name, i.e. the filename without `.ts`
 * @throws {Error} When the migration file cannot be read
 */
export function migrationContentHash(name: string,): string {
  const file = path.join(__dirname, "migrations", `${name}.ts`,);
  return createHash("sha256",).update(readFileSync(file,),).digest("hex",);
}

/**
 * Record (or refresh) the content hash of a just-applied migration, in the
 * caller's open transaction.
 * @param database
 * @param name - applied migration name
 * @returns void
 */
export async function recordMigrationHash<DB,>(database: Kysely<DB>, name: string,): Promise<void> {
  await sql`
    insert into migration_hashes (name, hash) values (${name}, ${migrationContentHash(name,)})
    on conflict(name) do update set hash = excluded.hash
  `.execute(database,);
}

/**
 * Applied migrations whose recorded hash no longer matches the current file.
 * @param database
 * @returns list of `{ name, hash }` rows that drifted (possibly empty)
 */
export async function collectMigrationHashMismatches<DB,>(
  database: Kysely<DB>,
): Promise<MigrationHashRow[]> {
  let rows: MigrationHashRow[];
  try {
    ({ rows, } = await sql<MigrationHashRow>`select name, hash from migration_hashes`.execute(database,));
  } catch (error) {
    // The table is created by 039; a fresh database that has not reached 039
    // yet has nothing to compare — treat as "no ledger, no drift".
    if (!(error instanceof Error) || !error.message.includes("no such table",)) { throw error; }
    return [];
  }

  const drifted: MigrationHashRow[] = [];
  for (const row of rows) {
    let current: string;
    try {
      current = migrationContentHash(row.name,);
    } catch {
      // Missing file: the stale-name guard reports retired migrations; skip here.
      continue;
    }

    if (current !== row.hash) { drifted.push(row,); }
  }

  return drifted;
}

/**
 * Boot-time drift gate. Pre-1.0.0 a mismatch logs a prominent WARN and
 * continues; at/after 1.0.0 it fails the boot naming the migration.
 * @param mismatches - drifted rows from {@link collectMigrationHashMismatches}
 * @param release - whether the running version is at/after 1.0.0
 * @throws {Error} When `release` is true and any migration drifted
 * @returns void
 */
export function assertNoMigrationDrift(mismatches: MigrationHashRow[], release: boolean,): void {
  if (mismatches.length === 0) { return; }

  const log = getLogger().child({ module: "migrate", },);
  const names = mismatches.map((row,) => row.name);

  // NOTE: a hard content-hash check at every version (including pre-1.0.0) was considered and deferred to the 1.0.0 cutoff by operator decision.
  if (release) {
    log.error(
      `Migration content drift: ${mismatches.length} applied migration(s) no longer match their recorded hash`,
      undefined,
      { drifted: names, },
    );
    throw new Error(
      `Database migration content drift: applied hash mismatch for:\n${
        mismatches.map((row,) => `  - ${row.name}`).join("\n",)
      }\n\nEdited or renumbered shipped migrations are not supported. Restore the\noriginal migration files, or recreate the DB (db:reinit) if the change is intended.`,
    );
  }

  log.warn(
    `Migration content drift (pre-1.0.0, continuing): ${mismatches.length} applied migration(s) no longer match their recorded hash`,
    { drifted: names, },
  );
}
