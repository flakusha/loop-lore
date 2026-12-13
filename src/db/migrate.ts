// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type Kysely, sql, } from "kysely";
import type { Migration, } from "kysely/migration";
import { Migrator, } from "kysely/migration";
import { readdirSync, } from "node:fs";
import path from "node:path";
import { APP_VERSION, } from "../config/constants";
import { loadConfig, } from "../config/load";
import { resolveDbPath, } from "../config/state-dir";
import { createLogger, getLogger, } from "../logger";
import { parseIntOr, } from "../utils/parse-number";
import { getDatabase, } from "./index";
import { assertNoMigrationDrift, collectMigrationHashMismatches, recordMigrationHash, } from "./migration-hash";

// Re-exported so boot code (src/server/start.ts) imports both migration
// phases from one module and stays under the file-size gate.
export { runDataMigrations, } from "./data-migrations/runner";

/**
 * Migration filename regex — three-digit numeric prefix then `_` then name.
 * Stray files (README.md, dotfiles, helpers, colocated `*.test.ts`) are
 * filtered out so they cannot accidentally register as a migration.
 * BUG-migration-ordering-ambiguous-via-localecompare-duplicate-num.
 */
export const MIGRATION_FILENAME = /^(\d{3})_(?!.*\.test\.ts$).+\.ts$/;

/**
 * Extract the leading numeric prefix from a migration filename, or NaN
 * when the file is not a recognized migration (filtered earlier).
 * @param name
 */
function migrationPrefix(name: string,): number {
  const match = name.match(MIGRATION_FILENAME,);
  return match ? Number(match[1],) : Number.NaN;
}

/**
 * Numeric-aware comparator: order by leading NNN prefix, then
 * alphabetically for ties. Replaces `localeCompare`, which was
 * locale-dependent (Turkish locale broke ordering of `011_*` vs `010_*`)
 * and gave no guarantee for files with the same prefix (e.g. `041a_` vs
 * `041b_`). BUG-migration-ordering-ambiguous-via-localecompare.
 * @param a
 * @param b
 * @returns {number}
 */
export function compareMigrationNames(a: string, b: string,): number {
  const an = migrationPrefix(a,);
  const bn = migrationPrefix(b,);
  if (!Number.isNaN(an,) && !Number.isNaN(bn,)) {
    if (an !== bn) { return an - bn; }
  } else if (!Number.isNaN(an,)) { return -1; }
  else if (!Number.isNaN(bn,)) { return 1; }

  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Load schema migrations from src/db/migrations/ (filename = migration name).
 * Exported for testing — production callers should use {@link runMigrations}.
 * @returns map of migration name → `Migration` instance, in declared order.
 */
export async function getMigrationFiles(): Promise<Record<string, Migration>> {
  const migrationsDirectory = path.join(__dirname, "migrations",);
  const matched: string[] = [];
  // Filter: only `NNN_name.ts` (three-digit numeric prefix) registration
  // files. Stray `.ts` (helpers, README siblings, `.test.ts` colocated)
  // would otherwise register as migrations. Two filters stacked:
  //   1. Strict `NNN_name.ts` shape excludes README, helpers, tests.
  //   2. Numeric comparator below guarantees deterministic order across
  //      locales (replaces the previous `localeCompare`).
  for (const f of readdirSync(migrationsDirectory,)) {
    if (!MIGRATION_FILENAME.test(f,)) { continue; }
    matched.push(f,);
  }

  const files = matched.toSorted(compareMigrationNames,);
  const migrations: Record<string, Migration> = {};
  for (const file of files) {
    const module = await import(path.join(migrationsDirectory, file,));
    const name = file.replace(/\.ts$/, "",);

    migrations[name] = module.default ?? module;
  }

  return migrations;
}

/**
 * Content hash of a migration's body (up + down). Uses the same sha256
 * convention as the rest of the codebase (Bun.CryptoHasher).
 * @param migration
 * @returns hex digest
 */
export function migrationHash(migration: Migration,): string {
  const body = `${migration.up?.toString() ?? ""}\n${migration.down?.toString() ?? ""}`;
  return new Bun.CryptoHasher("sha256",).update(body,).digest("hex",);
}

/**
 * Fail-fast guard: reject databases whose applied migrations no longer exist
 * in src/db/migrations/.
 *
 * After the 14-file S2 baseline, applied migrations are append-only — deleting
 * or renumbering a shipped migration orphans its `kysely_migration` row. Local
 * DBs are disposable, so the recovery is export → db:reinit → import.
 * @param database
 * @param migrations
 * @throws {Error} When applied migrations are missing from the provider
 * @returns void
 */
export async function assertMigrationsNotStale<DB,>(
  database: Kysely<DB>,
  migrations: Record<string, Migration>,
): Promise<void> {
  let applied: string[];
  try {
    // kysely_migration is created/managed by the Migrator via raw SQL and is
    // not part of the typed DB schema, so query it with the sql template.
    const { rows, } = await sql<{ name: string }>`select name from kysely_migration`.execute(database,);
    applied = rows.map((row,) => row.name);
  } catch (error) {
    // Fresh database — the table does not exist until the first migration runs.
    // Any OTHER failure (locked DB, I/O error, permissions) must not be
    // mistaken for "nothing applied": that would silently skip this guard.
    if (!(error instanceof Error) || !error.message.includes("no such table",)) {
      throw error;
    }

    applied = [];
  }

  // Old databases have no hash column yet: runMigrations adds it and
  // backfills the values after the migrator finishes. Until then this is a
  // name-only check — no false positives from missing hashes.
  let stored = new Map<string, string | null>();
  try {
    const { rows, } = await sql<{ name: string; hash: string | null }>`select name, hash from kysely_migration`.execute(
      database,
    );

    stored = new Map(rows.map((row,) => [row.name, row.hash,]),);
  } catch {
    // Name-only fallback — nothing stored to compare.
  }

  const missing: string[] = [];
  const changed: string[] = [];
  for (const name of applied) {
    if (!(name in migrations)) {
      missing.push(name,);
      continue;
    }

    const oldHash = stored.get(name,);
    if (oldHash != null && oldHash !== migrationHash(migrations[name]!,)) {
      changed.push(name,);
    }
  }

  missing.sort((a, b,) => a.localeCompare(b,));
  changed.sort((a, b,) => a.localeCompare(b,));
  if (missing.length === 0 && changed.length === 0) { return; }

  const log = getLogger().child({ module: "migrate", },);
  const all = [...missing, ...changed,];
  log.error(
    `Stale migrations detected: ${all.length} applied migration(s) no longer match src/db/migrations/`,
    undefined,
    { missing, changed, },
  );

  throw new Error(
    `Database has ${all.length} applied migration(s) missing or changed in src/db/migrations/:\n` +
      Array.from(all, (name,) => `  - ${name}`,).join("\n",) +
      `\n\nThis local database predates the current baseline (or an applied migration body changed);` +
      `\nRecovery: export any data you need, recreate the DB (db:reinit), then import.`,
  );
}

/**
 * Bounded time a boot waits for another process's migration run before
 * failing loud. Matches the per-connection default in createSqliteDialect —
 * set explicitly here so runMigrations never inherits an unbounded (or
 * foreign) busy timeout from a caller-built handle.
 */
const MIGRATION_BUSY_TIMEOUT_MS = 5000;

/**
 * Best-effort filesystem path of the database behind this handle, for
 * contention errors. `PRAGMA database_list` is connection-local and takes no
 * locks, so it stays readable while another process holds the write lock.
 * @param database
 * @returns the `main` database file, or "(unknown)" when it cannot be read
 */
async function describeDatabaseFile<DB,>(database: Kysely<DB>,): Promise<string> {
  try {
    const { rows, } = await sql<{ name: string; file: string }>`PRAGMA database_list`.execute(database,);
    const main = rows.find((row,) => row.name === "main");
    if (main?.file) { return main.file; }
  } catch {
    // Fall through — the path is diagnostic, never load-bearing.
  }

  return "(unknown)";
}

/**
 * @param database
 * @returns void
 * @throws {Error}
 */
export async function runMigrations(
  database: ReturnType<typeof getDatabase>,
  opts: { appVersion?: string } = {},
): Promise<void> {
  const log = getLogger().child({ module: "migrate", },);
  // Single version source (package.json via APP_VERSION). At/after 1.0.0 a
  // migration content-hash mismatch fails the boot; pre-1.0.0 it only warns.
  const appVersion = opts.appVersion ?? APP_VERSION;
  const release = parseIntOr(appVersion.split(".",)[0] ?? "0", 0,) >= 1;

  const migrations = await getMigrationFiles();
  await assertMigrationsNotStale(database, migrations,);

  // Cross-process guard (BUG-concurrent-migrations-race-on-a-shared-sqlite-file):
  // the Kysely Migrator takes no SQLite lock of its own (SqliteAdapter's
  // acquireMigrationLock is a no-op and it runs migration DDL without a
  // transaction), so two processes sharing one file would both read the same
  // kysely_migration state and apply the same DDL. BEGIN IMMEDIATE takes the
  // RESERVED lock up front: a second process either waits for the first
  // (bounded by the busy timeout, then sees the first's rows and applies
  // nothing) or fails loud below. No shipped migration opens its own
  // transaction (only trigger bodies contain BEGIN), so nothing inside can
  // prematurely close this transaction.
  await sql.raw(`PRAGMA busy_timeout = ${MIGRATION_BUSY_TIMEOUT_MS}`,).execute(database,);
  const dbPath = await describeDatabaseFile(database,);
  try {
    await sql.raw("BEGIN IMMEDIATE",).execute(database,);
  } catch (error) {
    if (!(error instanceof Error) || !/database is locked|SQLITE_BUSY/i.test(error.message,)) { throw error; }
    throw new Error(
      `Migration lock contention on ${dbPath}: another process is migrating this database. ` +
        `Wait for it to finish, then retry (BEGIN IMMEDIATE timed out after ${MIGRATION_BUSY_TIMEOUT_MS}ms).`,
      { cause: error, },
    );
  }

  try {
    const migrator = new Migrator({
      db: database,
      provider: {
        getMigrations: async (): Promise<Record<string, Migration>> => migrations,
      },
    },);

    const { error, results, } = await migrator.migrateToLatest();

    if (results) {
      for (const result of results) {
        log.info(`Migration ${result.migrationName}: ${result.status}`,);
        // Record the content hash atomically with the migration run (same
        // transaction) so an apply and its hash can never diverge.
        if (result.status === "Success") {
          await recordMigrationHash(database, result.migrationName,);
        }
      }
    }

    if (error) {
      log.error("Migration failed", error instanceof Error ? error : undefined,);
      throw new Error("Migration failed — see above", { cause: error, },);
    }

    // Content-hash drift gate: compare every recorded hash against the
    // current migration files before releasing the migration lock.
    assertNoMigrationDrift(await collectMigrationHashMismatches(database,), release,);

    await sql.raw("COMMIT",).execute(database,);
  } catch (error) {
    try {
      await sql.raw("ROLLBACK",).execute(database,);
    } catch {
      // Best-effort release: the connection may already be out of the
      // transaction (e.g. COMMIT itself failed). Never mask the original error.
    }

    throw error;
  }

  log.info("Database migrations completed successfully",);
}

/**
 * CLI entrypoint. The DB factory is injectable so the failure path can
 * assert the handle is released when migrations throw.
 * @param options - optional DB factory for tests
 */
export async function migrate(options: {
  openDatabase?: () => ReturnType<typeof getDatabase>;
} = {},): Promise<void> {
  createLogger();
  const config = loadConfig();
  const database = options.openDatabase?.() ?? getDatabase(resolveDbPath(process.env, config.server,),);
  try {
    await runMigrations(database,);
  } finally {
    await database.destroy();
  }
}

// Run only when executed directly (bun run src/db/migrate.ts).
// No top-level await here: CommonJS bytecode output (--bytecode) forbids TLA.
if (import.meta.main) {
  migrate().catch((error: unknown,) => {
    getLogger().fatal("migration failed", error instanceof Error ? error : new Error(String(error,),),);
    process.exit(1,);
  },);
}
