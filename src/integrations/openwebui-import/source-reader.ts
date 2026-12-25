// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  defaultRedactHomePath,
  OpenWebUiImportError,
  redactHomePath,
  redactManifestPaths,
  resolvePathWithinRoot,
  resolveSourceRoot,
} from "./redaction";
import {
  collectOpenWebUiCounts,
  countOpenWebUiSkippedSecrets,
  detectOpenWebUiSchema,
} from "./source-schema";
import type {
  OpenWebUiSnapshotResult,
  OpenWebUiSourceManifest,
  ReadOpenWebUiSourceOptions,
  ReadOpenWebUiSourceResult,
  SnapshotOpenWebUiDbOptions,
} from "./types";

export {
  collectOpenWebUiCounts,
  countOpenWebUiSkippedSecrets,
  detectOpenWebUiSchema,
  OPENWEBUI_PROBE_TABLES,
} from "./source-schema";
export type { OpenWebUiProbeTable, OpenWebUiSchemaInfo, } from "./source-schema";

const SQLITE_HEADER = "SQLite format 3\0";
const HEADER_LENGTH = 16;
const DB_FILENAME = "webui.db";
const WAL_FILENAME = "webui.db-wal";
const SHM_FILENAME = "webui.db-shm";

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
    src.run("VACUUM INTO ?", [snapshotPath,],);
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
      const skippedSecrets = countOpenWebUiSkippedSecrets(db,);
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
