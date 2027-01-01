// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 750

/**
 * JSON dump/restore for recovery and checkpointing (SQLite-only, replace-only).
 *
 * Layout: a directory bundle with `manifest.json` plus one JSONL file per
 * table (`<table>.jsonl` or `<table>.jsonl.gz`). The manifest records the exact
 * applied migration names + content hashes, columns, row counts, and SHA-256
 * of each stored table file. Domain tables come from `SCHEMA.tableNames`, the
 * four FTS5 virtual tables are dumped explicitly, and FTS shadow tables are
 * never touched (they are rebuilt by FTS5 itself).
 *
 * Restore builds a fresh database by running migrations at the matching head,
 * rejects any migration/table/column/checksum mismatch, drops captured
 * triggers before loading rows (so counter/FTS triggers cannot double-count),
 * restores explicit rowids for FTS-coupled tables, recreates the triggers,
 * verifies counts + `PRAGMA integrity_check`, then swaps the validated file
 * over the live database using the same pre-restore backup/close/WAL-truncate
 * flow as `backup-restore.ts`. The process must be restarted to serve the
 * restored database.
 */

import { Database, } from "bun:sqlite";
import { Kysely, } from "kysely";
import { createHash, randomUUID, } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync, } from "node:zlib";
import { resolveInstanceSlug, } from "../config/state-dir";
import { isRecord, safeJsonParse, safeJsonStringify, } from "../utils";
import { toDate, } from "../utils/date";
import { createDbBackup, dbBackupDir, type RawSqlite, } from "./backup-restore";
import { createSqliteDialect, type DB, } from "./index";
import { getMigrationFiles, runMigrations, } from "./migrate";
import { migrationContentHash, } from "./migration-hash";
import { SCHEMA, } from "./schema-manifest";

export const JSON_DUMP_FORMAT = "loop-lore-json-dump";
export const JSON_DUMP_VERSION = 1;

/** Applied migration names plus the recorded content hash per name. */
export interface JsonDumpMigrationMeta {
  names: string[];
  hashes: Record<string, string>;
}

/** Metadata for one dump table file. */
export interface JsonDumpTableMeta {
  name: string;
  kind: "table" | "fts";
  columns: string[];
  /** Single-column INTEGER PRIMARY KEY column aliasing rowid, or null. */
  rowidAlias: string | null;
  rowCount: number;
  sha256: string;
  file: string;
}

/** Manifest stored at `<dumpDir>/manifest.json`. */
export interface JsonDumpManifest {
  format: typeof JSON_DUMP_FORMAT;
  version: typeof JSON_DUMP_VERSION;
  createdAt: string;
  instanceSlug: string;
  compression: "none" | "gzip";
  migrations: JsonDumpMigrationMeta;
  tables: JsonDumpTableMeta[];
}

export interface DumpDatabaseToJsonOpts {
  /** Open `bun:sqlite` handle to the source database. */
  sqlite: Database;
  /** Directory the bundle is written into (created if missing). */
  outDir: string;
  gzip?: boolean;
  instanceSlug?: string;
  now?: Date;
}

export interface DumpDatabaseJsonResult {
  dir: string;
  manifestPath: string;
  tableCount: number;
  rowCount: number;
}

export interface RestoreDatabaseFromJsonOpts {
  /** Directory bundle produced by {@link dumpDatabaseToJson}. */
  dumpDir: string;
  /** Live SQLite database file to replace. */
  livePath: string;
  /** Open handle to the live database, used for the pre-restore snapshot. */
  sqlite: RawSqlite;
  /** Backup directory for the pre-restore snapshot. */
  dir: string;
  /** Closes the live handles before the file is replaced. */
  closeDb: () => Promise<void>;
  now?: Date;
}

export interface RestoreDatabaseJsonResult {
  preRestoreBackup: string;
  restartRequired: true;
  tableCount: number;
  rowCount: number;
}

/** Thrown when a dump or restore target is malformed, mismatched, or unusable. */
export class InvalidJsonDumpError extends Error {
  constructor(message: string,) {
    super(message,);
    this.name = "InvalidJsonDumpError";
  }
}

// FTS5 virtual tables excluded from SCHEMA (their shadow tables are internal).
const FTS_TABLE_SET: Record<string, true> = {
  lore_fts: true,
  memories_fts: true,
  messages_fts: true,
  rag_chunks_fts: true,
};

const FTS_TABLES = Object.keys(FTS_TABLE_SET,);
// Migration bookkeeping tables travel via manifest metadata, not as data rows.
const EXCLUDED_DATA_TABLES: Record<string, true> = { migration_hashes: true, };

interface TableColumn {
  name: string;
  type: string;
  notnull: number;
  pk: number;
}

type DumpValue =
  | null
  | string
  | number
  | { readonly $blob: string }
  | { readonly $int: string }
  | { readonly $real: string };

type RestoreValue = null | string | number | bigint | Uint8Array;

interface ParsedRow {
  r: number | bigint;
  v: RestoreValue[];
}

type ColumnKind = "text" | "integer" | "real" | "blob" | "any";

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER,);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER,);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const BLOB_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const INT_STRING_RE = /^-?\d+$/;

function escapeIdent(ident: string,): string {
  return ident.replaceAll('"', '""',);
}

function assertExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
): void {
  const keys = Object.keys(value,);
  if (keys.length !== expected.length || expected.some((key,) => !Object.hasOwn(value, key,))) {
    throw new InvalidJsonDumpError(`${label} has unexpected or missing keys`,);
  }
}

function sentinelString(value: unknown, key: "$blob" | "$int" | "$real",): string | undefined {
  if (!isRecord(value,)) { return undefined; }
  const keys = Object.keys(value,);
  if (keys.length !== 1 || keys[0] !== key) { return undefined; }
  const field = value[key];
  return typeof field === "string" ? field : undefined;
}

/**
 * Directory holding named JSON dump bundles for this instance.
 * @returns `<archiveDir>/db/json`
 */
export function jsonDumpDir(): string {
  return path.join(dbBackupDir(), "json",);
}

/**
 * Validate a bare dump bundle name (no separators or traversal segments).
 * @throws {InvalidJsonDumpError} when the name is not a bare directory name
 */
export function validateDumpName(name: string,): string {
  if (
    name.length === 0 || name === "." || name === ".." || name.includes("/",) || name.includes("\\",) ||
    name.includes("..",)
  ) {
    throw new InvalidJsonDumpError("Invalid dump name",);
  }

  return name;
}

/**
 * Resolve an existing dump directory inside `root`, rejecting path traversal
 * and symlink escapes (same containment rules as `resolveBackupPath`).
 * @throws {InvalidJsonDumpError} when the name escapes the root or is missing
 */
export function resolveDumpDir(root: string, name: string,): string {
  validateDumpName(name,);
  const base = path.resolve(root,);
  const candidate = path.resolve(base, name,);
  if (path.dirname(candidate,) !== base) { throw new InvalidJsonDumpError("Invalid dump name",); }

  let realBase: string;
  let realTarget: string;
  try {
    realBase = fs.realpathSync(base,);
    realTarget = fs.realpathSync(candidate,);
  } catch (error) {
    const code = isRecord(error,) && typeof error.code === "string" ? error.code : undefined;
    if (code === "ENOENT") { throw new InvalidJsonDumpError(`Dump "${name}" not found`,); }
    throw new InvalidJsonDumpError("Invalid dump name",);
  }

  if (path.dirname(realTarget,) !== realBase || !fs.statSync(realTarget,).isDirectory()) {
    throw new InvalidJsonDumpError("Invalid dump name",);
  }

  return realTarget;
}

function dataTableNames(): string[] {
  const domain = SCHEMA.tableNames.filter((name,) => EXCLUDED_DATA_TABLES[name] !== true);
  return [...domain, ...FTS_TABLES,].sort();
}

function expectedFileName(table: string, compression: JsonDumpManifest["compression"],): string {
  return `${table}.jsonl${compression === "gzip" ? ".gz" : ""}`;
}

function tableColumns(sqlite: Database, table: string,): TableColumn[] {
  return sqlite.query<TableColumn, []>(`PRAGMA table_info("${escapeIdent(table,)}")`,).all();
}

function rowidAliasOf(columns: TableColumn[],): string | null {
  if (columns.some((column,) => column.name.toLowerCase() === "rowid")) { return null; }
  const pkColumns = columns.filter((column,) => column.pk > 0);
  if (pkColumns.length !== 1) { return null; }
  const only = pkColumns[0]!;
  return only.type.trim().toUpperCase() === "INTEGER" ? only.name : null;
}

function encodeInteger(value: bigint,): number | { readonly $int: string } {
  return value >= MIN_SAFE_BIGINT && value <= MAX_SAFE_BIGINT
    ? Number(value,)
    : { $int: value.toString(), };
}

function encodeValue(value: unknown, column: TableColumn, table: string,): DumpValue {
  if (value === null) {
    if (column.notnull === 1) {
      throw new InvalidJsonDumpError(`null value for NOT NULL column ${table}.${column.name}`,);
    }

    return null;
  }

  const type = column.type.trim().toLowerCase();
  const kind: ColumnKind = type === "text" || type === "integer" || type === "real" || type === "blob"
    ? type
    : "any";

  if (kind === "text") {
    if (typeof value === "string") { return value; }
    throw new InvalidJsonDumpError(`unsupported text value for ${table}.${column.name}`,);
  }

  if (kind === "blob") {
    if (value instanceof Uint8Array) {
      return { $blob: Buffer.from(value,).toString("base64",), };
    }

    throw new InvalidJsonDumpError(`unsupported blob value for ${table}.${column.name}`,);
  }

  if (kind === "integer") {
    if (typeof value === "bigint") { return encodeInteger(value,); }
    if (typeof value === "number" && Number.isInteger(value,)) { return encodeInteger(BigInt(value,),); }
    throw new InvalidJsonDumpError(`unsupported integer value for ${table}.${column.name}`,);
  }

  if (kind === "real") {
    if (typeof value === "number") {
      if (Number.isFinite(value,)) { return value; }
      return { $real: Number.isNaN(value,) ? "NaN" : value > 0 ? "Infinity" : "-Infinity", };
    }

    throw new InvalidJsonDumpError(`unsupported real value for ${table}.${column.name}`,);
  }

  // FTS5 columns carry no declared type; encode by runtime type.
  if (typeof value === "string") { return value; }
  if (typeof value === "bigint") { return encodeInteger(value,); }
  if (typeof value === "number") {
    if (Number.isFinite(value,)) {
      return Number.isInteger(value,) && !Number.isSafeInteger(value,)
        ? { $int: BigInt(value,).toString(), }
        : value;
    }

    return { $real: Number.isNaN(value,) ? "NaN" : value > 0 ? "Infinity" : "-Infinity", };
  }

  if (value instanceof Uint8Array) {
    return { $blob: Buffer.from(value,).toString("base64",), };
  }

  throw new InvalidJsonDumpError("Unsupported SQLite value type in source row",);
}

function encodeRow(
  row: Array<string | bigint | number | Uint8Array | null>,
  columns: TableColumn[],
  table: string,
): string {
  const [rawRowid, ...values] = row;
  if (values.length !== columns.length) {
    throw new InvalidJsonDumpError("Source row does not match the table column count",);
  }

  if (typeof rawRowid !== "bigint" && typeof rawRowid !== "number") {
    throw new InvalidJsonDumpError("Source row has no usable rowid",);
  }

  const rowid = typeof rawRowid === "bigint" ? encodeInteger(rawRowid,) : rawRowid;
  const encoded = safeJsonStringify(
    { r: rowid, v: values.map((value, index,) => encodeValue(value, columns[index]!, table,)), },
  );

  if (!encoded.ok) { throw new InvalidJsonDumpError("Source row could not be serialized",); }

  return encoded.value;
}

function decodeValue(value: unknown, column: TableColumn, table: string,): RestoreValue {
  if (value === null) {
    if (column.notnull === 1) {
      throw new InvalidJsonDumpError(`null value for NOT NULL column ${table}.${column.name}`,);
    }

    return null;
  }

  const type = column.type.trim().toLowerCase();
  const kind: ColumnKind = type === "text" || type === "integer" || type === "real" || type === "blob"
    ? type
    : "any";

  if (kind === "text") {
    if (typeof value === "string") { return value; }
    throw new InvalidJsonDumpError(`expected text cell at ${table}.${column.name}`,);
  }

  const blob = sentinelString(value, "$blob",);
  const int = sentinelString(value, "$int",);
  const real = sentinelString(value, "$real",);
  if (kind === "blob") {
    if (blob !== undefined && BLOB_BASE64_RE.test(blob,)) {
      return new Uint8Array(Buffer.from(blob, "base64",),);
    }

    throw new InvalidJsonDumpError(`expected base64 blob cell at ${table}.${column.name}`,);
  }

  if (kind === "integer") {
    if (typeof value === "number" && Number.isSafeInteger(value,)) { return value; }
    if (int !== undefined && INT_STRING_RE.test(int,)) { return BigInt(int,); }
    throw new InvalidJsonDumpError(`expected integer cell at ${table}.${column.name}`,);
  }

  if (kind === "real") {
    if (typeof value === "number" && Number.isFinite(value,)) { return value; }
    if (real === "NaN") { return Number.NaN; }
    if (real === "Infinity") { return Number.POSITIVE_INFINITY; }
    if (real === "-Infinity") { return Number.NEGATIVE_INFINITY; }
    throw new InvalidJsonDumpError(`expected real cell at ${table}.${column.name}`,);
  }

  if (typeof value === "string") { return value; }
  if (typeof value === "number" && Number.isFinite(value,)) { return value; }
  if (blob !== undefined && BLOB_BASE64_RE.test(blob,)) {
    return new Uint8Array(Buffer.from(blob, "base64",),);
  }

  if (int !== undefined && INT_STRING_RE.test(int,)) { return BigInt(int,); }
  if (real === "NaN") { return Number.NaN; }
  if (real === "Infinity") { return Number.POSITIVE_INFINITY; }
  if (real === "-Infinity") { return Number.NEGATIVE_INFINITY; }
  throw new InvalidJsonDumpError(`malformed cell at ${table}.${column.name}`,);
}

function decodeRowid(value: unknown,): number | bigint {
  if (typeof value === "number" && Number.isSafeInteger(value,)) { return value; }
  const int = sentinelString(value, "$int",);
  if (int !== undefined && INT_STRING_RE.test(int,)) { return BigInt(int,); }
  throw new InvalidJsonDumpError("Dump row has an invalid rowid",);
}

function parseRowLine(line: string, columns: TableColumn[], table: string,): ParsedRow {
  const parsed = safeJsonParse<unknown>(line,);
  if (!parsed.ok || !isRecord(parsed.value,)) {
    throw new InvalidJsonDumpError("Dump table file contains a malformed row",);
  }

  assertExactKeys(parsed.value, ["r", "v",], "Dump row",);
  const rawValues = parsed.value.v;
  if (!Array.isArray(rawValues,) || rawValues.length !== columns.length) {
    throw new InvalidJsonDumpError("Dump table file contains a malformed row",);
  }

  return {
    r: decodeRowid(parsed.value.r,),
    v: rawValues.map((entry, index,) => decodeValue(entry, columns[index]!, table,)),
  };
}

function readMigrationFingerprint(sqlite: Database,): JsonDumpMigrationMeta {
  const names = sqlite.query<{ name: string }, []>("SELECT name FROM kysely_migration ORDER BY name",).all().map(
    (row,) => row.name,
  );

  if (names.length === 0) {
    throw new InvalidJsonDumpError("Cannot dump a database with no applied migrations",);
  }

  const hashRows = sqlite
    .query<{ name: string; hash: string }, []>("SELECT name, hash FROM migration_hashes ORDER BY name",)
    .all();

  const hashByName = new Map(hashRows.map((row,) => [row.name, row.hash,] as const),);
  const hashes: Record<string, string> = {};
  for (const name of names) {
    const hash = hashByName.get(name,);
    if (hash === undefined) {
      throw new InvalidJsonDumpError(`Database has no recorded hash for applied migration ${name}`,);
    }

    hashes[name] = hash;
  }

  return { names, hashes, };
}

function dumpTable(
  sqlite: Database,
  name: string,
  outDir: string,
  gzip: boolean,
): { meta: JsonDumpTableMeta; rows: number } {
  const info = tableColumns(sqlite, name,);
  if (info.length === 0) {
    throw new InvalidJsonDumpError(`Table ${name} is missing from the database`,);
  }

  const columns = info.map((column,) => column.name);
  const statement = sqlite.query<Array<string | bigint | number | Uint8Array | null>, []>(
    `SELECT rowid, * FROM "${escapeIdent(name,)}" ORDER BY rowid`,
  );

  // Statement-local: returns every integer as bigint so 64-bit values survive
  // without mutating the caller's shared Database handle.
  statement.safeIntegers(true,);
  const rows = statement.values();
  const lines = rows.map((row,) => encodeRow(row, info, name,));
  const text = lines.length > 0 ? `${lines.join("\n",)}\n` : "";
  const raw = Buffer.from(text, "utf8",);
  const bytes = gzip ? gzipSync(raw,) : raw;
  const file = expectedFileName(name, gzip ? "gzip" : "none",);
  fs.writeFileSync(path.join(outDir, file,), bytes,);
  return {
    meta: {
      name,
      kind: FTS_TABLE_SET[name] === true ? "fts" : "table",
      columns,
      rowidAlias: rowidAliasOf(info,),
      rowCount: rows.length,
      sha256: createHash("sha256",).update(bytes,).digest("hex",),
      file,
    },
    rows: rows.length,
  };
}

/**
 * Write a consistent JSON dump bundle of the source database.
 *
 * The read transaction yields a point-in-time snapshot (SQLite WAL semantics);
 * the manifest is written last so a partially written bundle never claims to
 * be complete.
 * @throws {InvalidJsonDumpError} when migration metadata or a table is unusable
 */
export async function dumpDatabaseToJson(
  opts: DumpDatabaseToJsonOpts,
): Promise<DumpDatabaseJsonResult> {
  const { sqlite, outDir, } = opts;
  const gzip = opts.gzip ?? false;
  fs.mkdirSync(outDir, { recursive: true, },);

  let startedTransaction = false;
  if (!sqlite.inTransaction) {
    sqlite.run("BEGIN",);
    startedTransaction = true;
  }

  try {
    const migrations = readMigrationFingerprint(sqlite,);
    const tables: JsonDumpTableMeta[] = [];
    let totalRows = 0;
    for (const name of dataTableNames()) {
      const { meta, rows, } = dumpTable(sqlite, name, outDir, gzip,);
      tables.push(meta,);
      totalRows += rows;
    }

    const manifest: JsonDumpManifest = {
      format: JSON_DUMP_FORMAT,
      version: JSON_DUMP_VERSION,
      createdAt: (opts.now ?? new Date()).toISOString(),
      instanceSlug: opts.instanceSlug ?? resolveInstanceSlug(process.env,),
      compression: gzip ? "gzip" : "none",
      migrations,
      tables,
    };

    const encodedManifest = safeJsonStringify(manifest, 2,);
    if (!encodedManifest.ok) { throw new InvalidJsonDumpError("Dump manifest could not be serialized",); }

    const manifestPath = path.join(outDir, "manifest.json",);
    fs.writeFileSync(manifestPath, `${encodedManifest.value}\n`, "utf8",);
    return { dir: outDir, manifestPath, tableCount: tables.length, rowCount: totalRows, };
  } finally {
    if (startedTransaction) {
      try {
        sqlite.run("ROLLBACK",);
      } catch {
        // Transaction already ended by a failing statement — nothing to release.
      }
    }
  }
}

function parseTableMeta(value: unknown,): JsonDumpTableMeta {
  if (!isRecord(value,)) { throw new InvalidJsonDumpError("Dump manifest table entry is malformed",); }
  assertExactKeys(
    value,
    ["name", "kind", "columns", "rowidAlias", "rowCount", "sha256", "file",],
    "Dump manifest table entry",
  );

  const { name, kind, columns, rowidAlias, rowCount, sha256, file, } = value;
  if (typeof name !== "string" || name.length === 0) {
    throw new InvalidJsonDumpError("Dump manifest table entry is malformed",);
  }

  if (kind !== "table" && kind !== "fts") {
    throw new InvalidJsonDumpError("Dump manifest table entry is malformed",);
  }

  if (!Array.isArray(columns,) || columns.length === 0) {
    throw new InvalidJsonDumpError("Dump manifest columns are malformed",);
  }

  const columnNames: string[] = [];
  const seen = new Set<string>();
  for (const entry of columns) {
    if (typeof entry !== "string" || entry.length === 0 || seen.has(entry,)) {
      throw new InvalidJsonDumpError("Dump manifest columns are malformed",);
    }

    seen.add(entry,);
    columnNames.push(entry,);
  }

  if (rowidAlias !== null && (typeof rowidAlias !== "string" || rowidAlias.length === 0)) {
    throw new InvalidJsonDumpError("Dump manifest table entry is malformed",);
  }

  if (typeof rowCount !== "number" || !Number.isInteger(rowCount,) || rowCount < 0) {
    throw new InvalidJsonDumpError("Dump manifest table entry is malformed",);
  }

  if (typeof sha256 !== "string" || !SHA256_HEX_RE.test(sha256,)) {
    throw new InvalidJsonDumpError("Dump manifest table entry is malformed",);
  }

  if (typeof file !== "string" || file.length === 0) {
    throw new InvalidJsonDumpError("Dump manifest table entry is malformed",);
  }

  return { name, kind, columns: columnNames, rowidAlias, rowCount, sha256, file, };
}

function parseMigrationMeta(value: unknown,): JsonDumpMigrationMeta {
  if (!isRecord(value,)) { throw new InvalidJsonDumpError("Dump manifest migrations are malformed",); }
  assertExactKeys(value, ["names", "hashes",], "Dump manifest migrations",);
  if (!Array.isArray(value.names,) || !isRecord(value.hashes,)) {
    throw new InvalidJsonDumpError("Dump manifest migrations are malformed",);
  }

  const names: string[] = [];
  const seen = new Set<string>();
  for (const entry of value.names) {
    if (typeof entry !== "string" || entry.length === 0 || seen.has(entry,)) {
      throw new InvalidJsonDumpError("Dump manifest migration names are malformed",);
    }

    seen.add(entry,);
    names.push(entry,);
  }

  const hashes: Record<string, string> = {};
  for (const [name, hash,] of Object.entries(value.hashes,)) {
    if (typeof hash !== "string" || !SHA256_HEX_RE.test(hash,)) {
      throw new InvalidJsonDumpError("Dump manifest migration hashes are malformed",);
    }

    hashes[name] = hash;
  }

  return { names, hashes, };
}

function parseManifest(raw: unknown,): JsonDumpManifest {
  if (!isRecord(raw,)) { throw new InvalidJsonDumpError("Dump manifest is not an object",); }
  assertExactKeys(
    raw,
    ["format", "version", "createdAt", "instanceSlug", "compression", "migrations", "tables",],
    "Dump manifest",
  );

  if (raw.format !== JSON_DUMP_FORMAT) { throw new InvalidJsonDumpError("Unsupported dump format",); }
  if (raw.version !== JSON_DUMP_VERSION) {
    throw new InvalidJsonDumpError(`Unsupported dump version: ${String(raw.version,)}`,);
  }

  if (
    typeof raw.createdAt !== "string" || Number.isNaN(toDate(raw.createdAt,).getTime(),) ||
    typeof raw.instanceSlug !== "string" || raw.instanceSlug.length === 0 ||
    (raw.compression !== "none" && raw.compression !== "gzip") || !Array.isArray(raw.tables,)
  ) {
    throw new InvalidJsonDumpError("Dump manifest envelope is malformed",);
  }

  return {
    format: JSON_DUMP_FORMAT,
    version: JSON_DUMP_VERSION,
    createdAt: raw.createdAt,
    instanceSlug: raw.instanceSlug,
    compression: raw.compression,
    migrations: parseMigrationMeta(raw.migrations,),
    tables: raw.tables.map((entry,) => parseTableMeta(entry,)),
  };
}

function loadManifest(dumpDir: string,): JsonDumpManifest {
  let rawText: string;
  try {
    rawText = fs.readFileSync(path.join(dumpDir, "manifest.json",), "utf8",);
  } catch {
    throw new InvalidJsonDumpError("Dump manifest is missing or unreadable",);
  }

  const parsed = safeJsonParse<unknown>(rawText,);
  if (!parsed.ok) { throw new InvalidJsonDumpError("Dump manifest is not valid JSON",); }

  return parseManifest(parsed.value,);
}

function arraysEqual(left: readonly string[], right: readonly string[],): boolean {
  return left.length === right.length && left.every((value, index,) => value === right[index]);
}

function validateManifestTables(manifest: JsonDumpManifest,): void {
  const expected = new Set(dataTableNames(),);
  const seen = new Set<string>();
  for (const meta of manifest.tables) {
    if (!expected.has(meta.name,)) {
      throw new InvalidJsonDumpError(`Dump contains unexpected table: ${meta.name}`,);
    }

    if (seen.has(meta.name,)) {
      throw new InvalidJsonDumpError(`Dump repeats table: ${meta.name}`,);
    }

    seen.add(meta.name,);
    const expectedKind = FTS_TABLE_SET[meta.name] === true ? "fts" : "table";
    if (meta.kind !== expectedKind) {
      throw new InvalidJsonDumpError(`Dump table kind mismatch for ${meta.name}`,);
    }

    if (meta.file !== expectedFileName(meta.name, manifest.compression,)) {
      throw new InvalidJsonDumpError(`Dump table file name mismatch for ${meta.name}`,);
    }
  }

  const missing = [...expected,].filter((name,) => !seen.has(name,));
  if (missing.length > 0) {
    throw new InvalidJsonDumpError(`Dump is missing tables: ${missing.join(", ",)}`,);
  }
}

async function validateMigrationFingerprint(manifest: JsonDumpManifest,): Promise<void> {
  const migrations = await getMigrationFiles();
  const currentNames = Object.keys(migrations,).sort();
  const recorded = manifest.migrations;
  if (!arraysEqual(currentNames, [...recorded.names,].sort(),)) {
    throw new InvalidJsonDumpError("Dump migration fingerprint does not match current migrations",);
  }

  if (!arraysEqual(currentNames, Object.keys(recorded.hashes,).sort(),)) {
    throw new InvalidJsonDumpError("Dump migration fingerprint does not match current migrations",);
  }

  for (const name of currentNames) {
    let currentHash: string;
    try {
      currentHash = migrationContentHash(name,);
    } catch {
      throw new InvalidJsonDumpError(`Migration ${name} is missing from this build`,);
    }

    if (recorded.hashes[name] !== currentHash) {
      throw new InvalidJsonDumpError(`Dump migration fingerprint mismatch for ${name}`,);
    }
  }
}

function validateTableColumns(db: Database, manifest: JsonDumpManifest,): void {
  for (const meta of manifest.tables) {
    const info = tableColumns(db, meta.name,);
    const actualColumns = info.map((column,) => column.name);
    if (!arraysEqual(actualColumns, meta.columns,)) {
      throw new InvalidJsonDumpError(`Dump columns for ${meta.name} do not match the database schema`,);
    }

    if (rowidAliasOf(info,) !== meta.rowidAlias) {
      throw new InvalidJsonDumpError(`Dump rowid layout for ${meta.name} does not match the database schema`,);
    }
  }
}

function loadTable(
  db: Database,
  meta: JsonDumpTableMeta,
  compression: JsonDumpManifest["compression"],
  dumpDir: string,
): void {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(path.join(dumpDir, meta.file,),);
  } catch {
    throw new InvalidJsonDumpError(`Dump table file is unreadable: ${meta.file}`,);
  }

  if (createHash("sha256",).update(bytes,).digest("hex",) !== meta.sha256) {
    throw new InvalidJsonDumpError(`Dump checksum mismatch for ${meta.name}`,);
  }

  let text: string;
  try {
    text = (compression === "gzip" ? gunzipSync(bytes,) : bytes).toString("utf8",);
  } catch {
    throw new InvalidJsonDumpError(`Dump table file could not be decompressed: ${meta.file}`,);
  }

  const lines = text.length === 0 ? [] : text.replace(/\n$/, "",).split("\n",);
  if (lines.length !== meta.rowCount) {
    throw new InvalidJsonDumpError(`Dump row count mismatch for ${meta.name}`,);
  }

  const info = tableColumns(db, meta.name,);
  const alias = rowidAliasOf(info,);
  const insertColumns = alias ? meta.columns : ["rowid", ...meta.columns,];
  const columnSql = insertColumns.map((column,) => `"${escapeIdent(column,)}"`).join(", ",);
  const placeholderSql = insertColumns.map(() => "?").join(", ",);
  const statement = db.prepare(
    `INSERT INTO "${escapeIdent(meta.name,)}" (${columnSql}) VALUES (${placeholderSql})`,
  );

  for (const line of lines) {
    const { r, v, } = parseRowLine(line, info, meta.name,);
    const bindings: RestoreValue[] = alias ? v : [r, ...v,];
    statement.run(...bindings,);
  }

  const countRow = db.query<{ count: number }, []>(
    `SELECT COUNT(*) AS count FROM "${escapeIdent(meta.name,)}"`,
  ).get();

  if (countRow?.count !== meta.rowCount) {
    throw new InvalidJsonDumpError(`Restored row count mismatch for ${meta.name}`,);
  }
}

async function buildRestoredDatabase(
  tempPath: string,
  dumpDir: string,
  manifest: JsonDumpManifest,
): Promise<Database> {
  const migrationSqlite = new Database(tempPath,);
  const migrationDb = new Kysely<DB>({ dialect: createSqliteDialect(migrationSqlite,), },);
  try {
    await runMigrations(migrationDb,);
  } finally {
    await migrationDb.destroy();
  }

  const db = new Database(tempPath,);
  try {
    validateTableColumns(db, manifest,);
    const triggers = db.query<{ name: string; sql: string }, []>(
      "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL ORDER BY name",
    ).all();

    for (const trigger of triggers) {
      db.run(`DROP TRIGGER "${escapeIdent(trigger.name,)}"`,);
    }

    // Must be set before BEGIN: SQLite ignores PRAGMA foreign_keys changes
    // inside a transaction. Only one FK exists, but load order is still free.
    db.run("PRAGMA foreign_keys = OFF",);
    db.run("BEGIN IMMEDIATE",);
    try {
      const ordered = [
        ...manifest.tables.filter((meta,) => meta.kind === "table"),
        ...manifest.tables.filter((meta,) => meta.kind === "fts"),
      ];

      for (const meta of ordered) {
        loadTable(db, meta, manifest.compression, dumpDir,);
      }

      const violations = db.query("PRAGMA foreign_key_check",).all();
      if (violations.length > 0) {
        throw new InvalidJsonDumpError(
          `Restored dump violates ${violations.length} foreign key constraint(s)`,
        );
      }

      db.run("COMMIT",);
    } catch (error) {
      try {
        db.run("ROLLBACK",);
      } catch {
        // Original error is the one that matters.
      }

      throw error;
    }

    for (const trigger of triggers) {
      db.run(trigger.sql,);
    }

    const integrity = db.query<{ integrity_check: string }, []>("PRAGMA integrity_check",).get();
    if (integrity?.integrity_check !== "ok") {
      throw new InvalidJsonDumpError("Restored database failed SQLite integrity check",);
    }

    db.run("PRAGMA wal_checkpoint(TRUNCATE)",);
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // Already closed — preserve the original failure.
    }

    throw error;
  }
}

function fsyncPath(targetPath: string,): void {
  const fd = fs.openSync(targetPath, "r",);
  try {
    fs.fsyncSync(fd,);
  } finally {
    fs.closeSync(fd,);
  }
}

function removeSidecars(dbPath: string,): void {
  for (const sidecar of [`${dbPath}-wal`, `${dbPath}-shm`,]) {
    fs.rmSync(sidecar, { force: true, },);
  }
}

/**
 * Rebuild the live database from a validated JSON dump bundle.
 *
 * @throws {InvalidJsonDumpError} when the manifest, migrations, schema, checksums, or rows mismatch
 * @throws when building, validating, or swapping the rebuilt database fails
 */
export async function restoreDatabaseFromJson(
  opts: RestoreDatabaseFromJsonOpts,
): Promise<RestoreDatabaseJsonResult> {
  const { dumpDir, livePath, sqlite, dir, closeDb, } = opts;
  const manifest = loadManifest(dumpDir,);
  await validateMigrationFingerprint(manifest,);
  validateManifestTables(manifest,);

  fs.mkdirSync(path.dirname(livePath,), { recursive: true, },);
  const tempPath = `${livePath}.json-restore-${randomUUID().slice(0, 8,)}.tmp`;
  let tempHandle: Database | null = null;
  let renamed = false;
  try {
    tempHandle = await buildRestoredDatabase(tempPath, dumpDir, manifest,);
    tempHandle.close();
    tempHandle = null;
    removeSidecars(tempPath,);
    fsyncPath(tempPath,);

    const pre = await createDbBackup({
      sqlite,
      dir,
      ...(opts.now ? { now: opts.now, } : {}),
    },);

    sqlite.run("PRAGMA wal_checkpoint(TRUNCATE);",);
    await closeDb();
    removeSidecars(livePath,);
    fs.renameSync(tempPath, livePath,);
    renamed = true;
    fsyncPath(path.dirname(livePath,),);

    const rowCount = manifest.tables.reduce((sum, meta,) => sum + meta.rowCount, 0,);
    return {
      preRestoreBackup: pre.name,
      restartRequired: true,
      tableCount: manifest.tables.length,
      rowCount,
    };
  } finally {
    if (tempHandle) {
      try {
        tempHandle.close();
      } catch {
        // Already closed — cleanup still proceeds.
      }
    }

    if (!renamed) {
      fs.rmSync(tempPath, { force: true, },);
      removeSidecars(tempPath,);
    }
  }
}
