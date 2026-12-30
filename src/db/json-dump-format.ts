// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure format, codec and strict validation for loop-lore JSON DB dumps (v1).
 *
 * The dump envelope names its schema version explicitly and validates every
 * table/column against the generated schema manifest before any SQL identifier
 * is interpolated. BLOBs use an explicit base64 sentinel so JSON never relies
 * on `Buffer`'s non-portable object encoding.
 */
import { isRecord, safeJsonParse, safeJsonStringify, } from "../utils";
import { toDate, } from "../utils/date";
import { schemaMigrations, } from "./migrations/registry";
import { SCHEMA, } from "./schema-manifest";

/** Envelope format identifier for v1 JSON DB dumps. */
export const DUMP_FORMAT = "loop-lore-db-dump";
/** Envelope format version for v1 JSON DB dumps. */
export const DUMP_VERSION = 1;

/** Explicit base64 sentinel for a BLOB cell. */
export interface BlobCell {
  readonly $blob: string;
}

/** One dumped SQLite cell value. */
export type JsonCell = null | string | number | BlobCell;

/** One dumped table: manifest column list plus column-keyed rows. */
export interface JsonDbDumpTable {
  columns: string[];
  rowCount: number;
  rows: Array<Record<string, JsonCell>>;
}

/** v1 JSON DB dump envelope. */
export interface JsonDbDump {
  format: typeof DUMP_FORMAT;
  version: typeof DUMP_VERSION;
  createdAt: string;
  schemaVersion: string;
  tables: Record<string, JsonDbDumpTable>;
}

/** Thrown when a dump is malformed, unsupported, or inconsistent. */
export class JsonDbDumpError extends Error {
  constructor(message: string,) {
    super(message,);
    this.name = "JsonDbDumpError";
  }
}

const ENVELOPE_KEYS = ["format", "version", "createdAt", "schemaVersion", "tables",] as const;
const TABLE_KEYS = ["columns", "rowCount", "rows",] as const;
const BLOB_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Current migration head key used as the dump schema version.
 * @returns migration head key from registry insertion order
 */
export function currentSchemaVersion(): string {
  const names = Object.keys(schemaMigrations,);
  return names[names.length - 1] ?? "";
}

/**
 * Quote one manifest-validated SQLite identifier.
 * @param name - validated table or column name
 * @returns double-quoted identifier
 */
export function quoteIdent(name: string,): string {
  return `"${name.replaceAll('"', '""',)}"`;
}

/**
 * Test whether a value is the base64 BLOB cell sentinel.
 * @param value - candidate cell value
 * @returns true when the value is a valid BLOB cell
 */
export function isBlobCell(value: unknown,): value is BlobCell {
  if (!isRecord(value,)) { return false; }
  const keys = Object.keys(value,);
  const blob = value.$blob;
  return keys.length === 1 && keys[0] === "$blob" && typeof blob === "string" &&
    BLOB_BASE64_RE.test(blob,);
}

/**
 * Encode one raw SQLite value into its dump cell form.
 * @param value - raw value returned by bun:sqlite
 * @param tableName - owning table (for error messages)
 * @param columnName - owning column (for error messages)
 * @param columnMeta - manifest column metadata
 * @returns JSON-safe cell value
 * @throws {JsonDbDumpError} when value is null for NOT NULL or does not match the column type
 */
export function encodeCell(
  value: unknown,
  tableName: string,
  columnName: string,
  columnMeta: { type: string; notNull?: boolean },
): JsonCell {
  if (value === null) {
    if (columnMeta.notNull) {
      throw new JsonDbDumpError(`null value for NOT NULL column ${tableName}.${columnName}`,);
    }

    return null;
  }

  if (columnMeta.type === "blob" && value instanceof Uint8Array) {
    return { $blob: Buffer.from(value,).toString("base64",), };
  }

  if (columnMeta.type === "text" && typeof value === "string") { return value; }
  if (columnMeta.type === "integer" && typeof value === "number" && Number.isInteger(value,)) {
    return value;
  }

  if (columnMeta.type === "real" && typeof value === "number" && Number.isFinite(value,)) { return value; }
  throw new JsonDbDumpError(`unsupported value for ${tableName}.${columnName} (${columnMeta.type})`,);
}

/**
 * Decode one validated dump cell back to a SQLite binding.
 * @param value - validated dump cell
 * @returns binding for bun:sqlite
 */
export function decodeCell(value: JsonCell,): string | number | null | Uint8Array {
  if (value === null || typeof value === "string" || typeof value === "number") { return value; }
  return Buffer.from(value.$blob, "base64",);
}

function assertExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
): void {
  const keys = Object.keys(value,);
  if (keys.length !== expected.length) { throw new JsonDbDumpError(`${label} has unexpected keys`,); }
  for (const key of expected) {
    if (!Object.hasOwn(value, key,)) {
      throw new JsonDbDumpError(`${label} is missing key "${key}"`,);
    }
  }
}

function validateCell(
  value: unknown,
  tableName: string,
  columnName: string,
  columnMeta: { type: string; notNull?: boolean },
): void {
  if (value === null) {
    if (columnMeta.notNull) {
      throw new JsonDbDumpError(`null value for NOT NULL column ${tableName}.${columnName}`,);
    }

    return;
  }

  switch (columnMeta.type) {
    case "text":
      if (typeof value !== "string") {
        throw new JsonDbDumpError(`expected text cell at ${tableName}.${columnName}`,);
      }

      return;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value,)) {
        throw new JsonDbDumpError(`expected integer cell at ${tableName}.${columnName}`,);
      }

      return;
    case "real":
      if (typeof value !== "number" || !Number.isFinite(value,)) {
        throw new JsonDbDumpError(`expected real cell at ${tableName}.${columnName}`,);
      }

      return;
    case "blob":
      if (!isBlobCell(value,)) {
        throw new JsonDbDumpError(`expected base64 blob cell at ${tableName}.${columnName}`,);
      }

      return;
    default:
      throw new JsonDbDumpError(
        `unknown column type "${columnMeta.type}" at ${tableName}.${columnName}`,
      );
  }
}

function validateTable(tableName: string, table: unknown,): void {
  if (!isRecord(table,)) { throw new JsonDbDumpError(`table "${tableName}" must be an object`,); }
  assertExactKeys(table, TABLE_KEYS, `table "${tableName}"`,);

  const rawColumns = table.columns;
  const rawRows = table.rows;
  const rowCount = table.rowCount;
  if (!Array.isArray(rawColumns,)) {
    throw new JsonDbDumpError(`table "${tableName}" columns must be an array`,);
  }

  if (!Array.isArray(rawRows,)) {
    throw new JsonDbDumpError(`table "${tableName}" rows must be an array`,);
  }

  if (typeof rowCount !== "number" || !Number.isInteger(rowCount,) || rowCount < 0) {
    throw new JsonDbDumpError(`table "${tableName}" rowCount must be a non-negative integer`,);
  }

  if (rowCount !== rawRows.length) {
    throw new JsonDbDumpError(`table "${tableName}" rowCount does not match rows length`,);
  }

  const meta = SCHEMA.tableOf(tableName,).columns;
  const expectedColumns = SCHEMA.columnsOf(tableName,);
  if (rawColumns.length !== expectedColumns.length) {
    throw new JsonDbDumpError(`table "${tableName}" has the wrong column set`,);
  }

  const columns: string[] = [];
  const seen = new Set<string>();
  for (const column of rawColumns) {
    if (typeof column !== "string" || !Object.hasOwn(meta, column,) || seen.has(column,)) {
      throw new JsonDbDumpError(`table "${tableName}" has an unknown or duplicate column`,);
    }

    seen.add(column,);
    columns.push(column,);
  }

  for (const column of expectedColumns) {
    if (!seen.has(column,)) {
      throw new JsonDbDumpError(`table "${tableName}" is missing column "${column}"`,);
    }
  }

  rawRows.forEach((rawRow, index,) => {
    if (!isRecord(rawRow,)) {
      throw new JsonDbDumpError(`table "${tableName}" row ${index} must be an object`,);
    }

    const rowKeys = Object.keys(rawRow,);
    if (rowKeys.length !== columns.length) {
      throw new JsonDbDumpError(`table "${tableName}" row ${index} has the wrong column set`,);
    }

    for (const column of columns) {
      if (!Object.hasOwn(rawRow, column,)) {
        throw new JsonDbDumpError(`table "${tableName}" row ${index} is missing column "${column}"`,);
      }

      const columnMeta = meta[column];
      if (columnMeta === undefined) {
        throw new JsonDbDumpError(
          `table "${tableName}" has no manifest metadata for column "${column}"`,
        );
      }

      validateCell(rawRow[column], tableName, column, columnMeta,);
    }
  },);
}

/**
 * Strictly validate a parsed dump before any SQL identifier is used.
 * @param dump - candidate dump value
 * @throws {JsonDbDumpError} when format, schema version, table/column names, column sets or cells are invalid
 */
export function validateJsonDbDump(dump: unknown,): asserts dump is JsonDbDump {
  if (!isRecord(dump,)) { throw new JsonDbDumpError("dump must be an object",); }
  assertExactKeys(dump, ENVELOPE_KEYS, "dump envelope",);
  if (dump.format !== DUMP_FORMAT) {
    throw new JsonDbDumpError(`unsupported dump format "${String(dump.format,)}"`,);
  }

  if (dump.version !== DUMP_VERSION) {
    throw new JsonDbDumpError(`unsupported dump version "${String(dump.version,)}"`,);
  }

  const createdAt = dump.createdAt;
  if (typeof createdAt !== "string" || Number.isNaN(toDate(createdAt,).getTime(),)) {
    throw new JsonDbDumpError("dump createdAt must be an ISO timestamp string",);
  }

  const current = currentSchemaVersion();
  if (dump.schemaVersion !== current) {
    throw new JsonDbDumpError(
      `dump schemaVersion "${String(dump.schemaVersion,)}" does not match current "${current}"`,
    );
  }

  if (!isRecord(dump.tables,)) { throw new JsonDbDumpError("dump tables must be an object",); }

  const tables = dump.tables;
  for (const [tableName, table,] of Object.entries(tables,)) {
    if (!SCHEMA.tables.has(tableName,)) { throw new JsonDbDumpError(`unknown table "${tableName}"`,); }
    validateTable(tableName, table,);
  }
}

/**
 * Serialize a validated dump with the repo safe JSON helper.
 * @param dump - dump to serialize
 * @returns JSON text
 * @throws {JsonDbDumpError} when validation or serialization fails
 */
export function serializeJsonDbDump(dump: JsonDbDump,): string {
  validateJsonDbDump(dump,);
  const serialized = safeJsonStringify(dump,);
  if (!serialized.ok) {
    throw new JsonDbDumpError(`failed to serialize dump: ${serialized.error.message}`,);
  }

  return serialized.value;
}

/**
 * Parse and strictly validate a JSON DB dump.
 * @param text - JSON dump text
 * @returns validated dump
 * @throws {JsonDbDumpError} when JSON parsing or validation fails
 */
export function parseJsonDbDump(text: string,): JsonDbDump {
  const parsed = safeJsonParse<unknown>(text,);
  if (!parsed.ok) { throw new JsonDbDumpError(`invalid dump JSON: ${parsed.error.message}`,); }
  const value = parsed.value;
  validateJsonDbDump(value,);
  return value;
}
