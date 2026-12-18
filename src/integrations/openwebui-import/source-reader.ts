// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { safeJsonParse, } from "../../utils";
import {
  defaultRedactHomePath,
  isDeniedConfigKey,
  isDeniedSecretTable,
  OpenWebUiImportError,
  redactHomePath,
  redactManifestPaths,
  resolvePathWithinRoot,
  resolveSourceRoot,
} from "./redaction";
import type {
  OpenWebUiSnapshotResult,
  OpenWebUiSourceFeatures,
  OpenWebUiSourceManifest,
  ReadOpenWebUiSourceOptions,
  ReadOpenWebUiSourceResult,
  SnapshotOpenWebUiDbOptions,
} from "./types";

const SQLITE_HEADER = "SQLite format 3\0";
const HEADER_LENGTH = 16;
const DB_FILENAME = "webui.db";
const WAL_FILENAME = "webui.db-wal";
const SHM_FILENAME = "webui.db-shm";

/** Tables we probe for schema/feature detection and counts. */
export const OPENWEBUI_PROBE_TABLES = [
  "alembic_version",
  "chat",
  "chat_message",
  "file",
  "chat_file",
  "folder",
  "tag",
  "resource_tag",
  "model",
  "memory",
  "note",
  "prompt",
  "tool",
  "function",
  "config",
] as const;

export type OpenWebUiProbeTable = (typeof OPENWEBUI_PROBE_TABLES)[number];

export interface OpenWebUiSchemaInfo {
  alembicVersion: string | null;
  tablesPresent: string[];
  columnsByTable: Record<string, string[]>;
  features: OpenWebUiSourceFeatures;
  warnings: string[];
}

function hasSqliteHeader(filePath: string,): boolean {
  let fd: number;
  try {
    fd = fs.openSync(filePath, "r",);
  } catch {
    return false;
  }

  try {
    const buf = Buffer.alloc(HEADER_LENGTH,);
    const read = fs.readSync(fd, buf, 0, HEADER_LENGTH, 0,);
    return read === HEADER_LENGTH && buf.toString("latin1", 0, HEADER_LENGTH,) === SQLITE_HEADER;
  } finally {
    fs.closeSync(fd,);
  }
}

function assertReadableFile(filePath: string, label: string,): void {
  let st: fs.Stats;
  try {
    st = fs.statSync(filePath,);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new OpenWebUiImportError(`${label} is missing: ${filePath}`,);
    }

    throw new OpenWebUiImportError(`${label} is not accessible: ${filePath}`,);
  }

  if (!st.isFile()) {
    throw new OpenWebUiImportError(`${label} is not a file: ${filePath}`,);
  }
}

function fileExists(filePath: string,): boolean {
  try {
    return fs.statSync(filePath,).isFile();
  } catch {
    return false;
  }
}

/**
 * Validates OpenWebUI source DB file presence/layout before reading.
 * Returns warnings (e.g. WAL present -> snapshot will be used).
 * @throws {OpenWebUiImportError} When the source DB is missing, invalid, or WAL/SHM sidecars are inconsistent.
 */
export function inspectSourceDbFiles(sourceRoot: string,): {
  sourceDbPath: string;
  walExists: boolean;
  shmExists: boolean;
  warnings: string[];
} {
  const root = resolveSourceRoot(sourceRoot,);
  const sourceDbPath = resolvePathWithinRoot(root, DB_FILENAME,);
  const walPath = path.join(root, WAL_FILENAME,);
  const shmPath = path.join(root, SHM_FILENAME,);

  assertReadableFile(sourceDbPath, "OpenWebUI database (webui.db)",);
  if (!hasSqliteHeader(sourceDbPath,)) {
    throw new OpenWebUiImportError(
      `OpenWebUI database is not a valid SQLite file: ${sourceDbPath}`,
    );
  }

  // WAL/SHM are optional sidecars. If present but symlinked outside root, reject.
  const walExists = fileExists(walPath,);
  const shmExists = fileExists(shmPath,);
  if (walExists) { resolvePathWithinRoot(root, WAL_FILENAME,); }
  if (shmExists) { resolvePathWithinRoot(root, SHM_FILENAME,); }
  const warnings: string[] = [];

  if (walExists && !shmExists) {
    throw new OpenWebUiImportError(
      "OpenWebUI source has webui.db-wal but is missing webui.db-shm (partial copy); provide both WAL files or a quiesced webui.db snapshot",
    );
  }

  if (!walExists && shmExists) {
    throw new OpenWebUiImportError(
      "OpenWebUI source has webui.db-shm but is missing webui.db-wal (partial copy); provide a complete source directory",
    );
  }

  if (walExists) {
    warnings.push("WAL detected; using WAL-safe SQLite snapshot (source DB not copied raw)",);
  }

  return { sourceDbPath, walExists, shmExists, warnings, };
}

/**
 * Create a WAL-safe read-only snapshot of an OpenWebUI webui.db into a temp file.
 * Never writes to the source directory.
 * @throws {OpenWebUiImportError} When the source cannot be inspected or the snapshot cannot be created.
 */
export function snapshotOpenWebUiDb(
  sourceRootInput: string,
  opts: SnapshotOpenWebUiDbOptions = {},
): OpenWebUiSnapshotResult {
  const sourceRoot = resolveSourceRoot(sourceRootInput,);
  const { sourceDbPath, warnings, } = inspectSourceDbFiles(sourceRoot,);

  const tmpParent = opts.tmpDir ?? os.tmpdir();
  fs.mkdirSync(tmpParent, { recursive: true, },);
  const dir = fs.mkdtempSync(path.join(tmpParent, "openwebui-import-",),);
  const snapshotPath = path.join(dir, "webui.snapshot.db",);

  let src: Database | undefined;
  try {
    // Open source read-only; VACUUM INTO reads source (including WAL) and writes
    // a new consistent snapshot DB. The source file is never modified.
    src = new Database(sourceDbPath, { readonly: true, },);
    src.run("VACUUM INTO ?", snapshotPath,);
  } catch (err) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, },);
    } catch {
      // ignore cleanup failure
    }

    const msg = err instanceof Error ? err.message : String(err,);
    throw new OpenWebUiImportError(
      `Failed to create WAL-safe snapshot of OpenWebUI database: ${msg}`,
    );
  } finally {
    try {
      src?.close();
    } catch {
      // ignore close failure after read-only snapshot
    }
  }

  if (!hasSqliteHeader(snapshotPath,)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, },);
    } catch {
      // ignore cleanup failure
    }

    throw new OpenWebUiImportError("Snapshot was created but is not a valid SQLite database",);
  }

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) { return; }
    cleaned = true;
    try {
      fs.rmSync(dir, { recursive: true, force: true, },);
    } catch {
      // ignore
    }
  };

  return { sourceRoot, sourceDbPath, snapshotPath, warnings, cleanup, };
}

function listTableNames(db: Database,): string[] {
  const rows = db
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();

  return rows.map((r,) => r.name);
}

function listColumns(db: Database, table: string,): string[] {
  // Table name comes from sqlite_master, not user input.
  const rows = db.query<{ name: string }, []>(`PRAGMA table_info(\"${table.replace(/\"/g, '""',)}\")`,).all();
  return rows.map((r,) => r.name);
}

function readAlembicVersion(db: Database, tables: Set<string>,): string | null {
  if (!tables.has("alembic_version",)) { return null; }
  try {
    const row = db.query<{ version_num: string }, []>("SELECT version_num FROM alembic_version LIMIT 1",).get();
    return row?.version_num ?? null;
  } catch {
    return null;
  }
}

function sampleChatBlobHasHistoryOrMessages(db: Database, tables: Set<string>,): boolean {
  if (!tables.has("chat",)) { return false; }
  try {
    const cols = new Set(listColumns(db, "chat",),);
    if (!cols.has("chat",)) { return false; }
    const rows = db
      .query<{ chat: string | null }, []>(
        "SELECT chat FROM chat WHERE chat IS NOT NULL AND chat != '' LIMIT 20",
      )
      .all();

    for (const row of rows) {
      if (!row.chat) { continue; }
      const parsed = safeJsonParse<unknown>(row.chat,);
      if (!parsed.ok) { continue; }
      const value = parsed.value;
      if (!value || typeof value !== "object" || Array.isArray(value,)) { continue; }
      const obj = value as Record<string, unknown>;
      if ("history" in obj || "messages" in obj) { return true; }
    }

    return false;
  } catch {
    return false;
  }
}

function detectNormalizedChatMessage(db: Database, tables: Set<string>,): boolean {
  if (!tables.has("chat_message",)) { return false; }
  // Feature detection by table/column presence, not version string.
  const cols = new Set(listColumns(db, "chat_message",),);
  return cols.has("id",) && cols.has("chat_id",) && cols.has("content",);
}

/** Detect OpenWebUI schema/features from a read-only snapshot DB. */
export function detectOpenWebUiSchema(db: Database,): OpenWebUiSchemaInfo {
  const allTables = listTableNames(db,);
  const tableSet = new Set(allTables,);
  const tablesPresent = OPENWEBUI_PROBE_TABLES.filter((t,) => tableSet.has(t,));

  const columnsByTable: Record<string, string[]> = {};
  for (const table of tablesPresent) {
    try {
      columnsByTable[table] = listColumns(db, table,);
    } catch {
      columnsByTable[table] = [];
    }
  }

  const warnings: string[] = [];
  const alembicVersion = readAlembicVersion(db, tableSet,);
  if (tableSet.has("migratehistory",) && !tableSet.has("alembic_version",)) {
    warnings.push("Legacy migratehistory table present without alembic_version",);
  }

  if (!tableSet.has("chat",)) {
    warnings.push("chat table not found; source may not be an OpenWebUI database",);
  }

  const features: OpenWebUiSourceFeatures = {
    normalized_chat_message: detectNormalizedChatMessage(db, tableSet,),
    chat_blob_history: sampleChatBlobHasHistoryOrMessages(db, tableSet,),
  };

  return { alembicVersion, tablesPresent, columnsByTable, features, warnings, };
}

/** Row counts for selected present tables. */
export function collectOpenWebUiCounts(
  db: Database,
  tablesPresent: readonly string[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of tablesPresent) {
    try {
      const row = db
        .query<{ count: number }, []>(
          `SELECT COUNT(*) as count FROM \"${table.replace(/\"/g, '""',)}\"`,
        )
        .get();

      counts[table] = row?.count ?? 0;
    } catch {
      counts[table] = -1;
    }
  }

  return counts;
}

function countSkippedSecrets(db: Database, allTables: readonly string[],): number {
  let count = 0;

  for (const table of allTables) {
    if (!isDeniedSecretTable(table,)) { continue; }
    try {
      const row = db
        .query<{ count: number }, []>(`SELECT COUNT(*) as count FROM "${table.replace(/"/g, '""',)}"`,)
        .get();

      count += row?.count ?? 0;
    } catch {
      // Ignore unreadable denied table; do not emit table contents.
    }
  }

  if (allTables.includes("config",)) {
    try {
      const rows = db
        .query<{ data: string | null }, []>("SELECT data FROM config WHERE data IS NOT NULL AND data != ''",)
        .all();

      for (const row of rows) {
        if (!row.data) { continue; }
        const parsed = safeJsonParse<unknown>(row.data,);
        if (!parsed.ok || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value,)) {
          continue;
        }
        for (const key of Object.keys(parsed.value as Record<string, unknown>,)) {
          if (isDeniedConfigKey(key,)) {
            count += 1;
          }
        }
      }
    } catch {
      // Ignore malformed config rows; no secret values are surfaced.
    }
  }

  return count;
}

/**
 * Open a snapshot DB read-only. Caller owns closing it.
 * @throws {OpenWebUiImportError} When the file is missing, invalid, or cannot be opened read-only.
 */
export function openReadOnlySqlite(dbPath: string,): Database {
  assertReadableFile(dbPath, "SQLite snapshot",);
  if (!hasSqliteHeader(dbPath,)) {
    throw new OpenWebUiImportError(`Not a valid SQLite file: ${dbPath}`,);
  }

  try {
    return new Database(dbPath, { readonly: true, },);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err,);
    throw new OpenWebUiImportError(`Failed to open SQLite database read-only: ${msg}`,);
  }
}

/**
 * Read an OpenWebUI source: resolve root, WAL-safe snapshot, detect schema,
 * collect counts, return manifest. The snapshot remains on disk for downstream
 * slices; caller may use `cleanup()`.
 * @throws {OpenWebUiImportError} When source validation, snapshotting, or schema reading fails.
 */
export function readOpenWebUiSource(
  sourceRootInput: string,
  opts: ReadOpenWebUiSourceOptions = {},
): ReadOpenWebUiSourceResult {
  const snapshot = snapshotOpenWebUiDb(sourceRootInput, { tmpDir: opts.tmpDir, },);
  try {
    const db = openReadOnlySqlite(snapshot.snapshotPath,);
    try {
      const schema = detectOpenWebUiSchema(db,);
      const counts = collectOpenWebUiCounts(db, schema.tablesPresent,);
      const allTables = listTableNames(db,);
      const skippedSecrets = countSkippedSecrets(db, allTables,);
      const manifest: OpenWebUiSourceManifest = {
        sourceRoot: snapshot.sourceRoot,
        dbSnapshotPath: snapshot.snapshotPath,
        alembicVersion: schema.alembicVersion,
        tablesPresent: schema.tablesPresent,
        counts,
        warnings: [...snapshot.warnings, ...schema.warnings,],
        features: schema.features,
        skippedSecrets,
      };

      const redactionHome = opts.redactHomePath === undefined ? defaultRedactHomePath() : opts.redactHomePath;
      const redacted = redactManifestPaths(manifest, redactionHome,);
      // Also redact warning strings (manifest redaction already handled them, but be explicit).
      redacted.warnings = redacted.warnings.map((w,) => redactHomePath(w, redactionHome,));
      return {
        manifest: redacted,
        sourceRoot: snapshot.sourceRoot,
        snapshotPath: snapshot.snapshotPath,
        cleanup: snapshot.cleanup,
      };
    } finally {
      db.close();
    }
  } catch (err) {
    snapshot.cleanup();
    throw err;
  }
}
