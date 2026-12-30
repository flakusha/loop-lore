// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * JSON DB dump and reconstruction (v1, pure module: no routes, CLI or drivers).
 *
 * `dumpDatabaseJson` iterates the schema manifest; `restoreJsonDbDump` replaces
 * rows in a fully migrated database with triggers neutralized and foreign keys
 * disabled outside the transaction, then checks foreign keys and rebuilds the
 * four FTS5 indexes from their source tables.
 */
import type { Database, SQLQueryBindings, } from "bun:sqlite";
import {
  currentSchemaVersion,
  decodeCell,
  DUMP_FORMAT,
  DUMP_VERSION,
  encodeCell,
  type JsonCell,
  type JsonDbDump,
  JsonDbDumpError,
  type JsonDbDumpTable,
  quoteIdent,
  validateJsonDbDump,
} from "./json-dump-format";
import { SCHEMA, } from "./schema-manifest";

export {
  currentSchemaVersion,
  DUMP_FORMAT,
  DUMP_VERSION,
  JsonDbDumpError,
  parseJsonDbDump,
  serializeJsonDbDump,
  validateJsonDbDump,
} from "./json-dump-format";
export type { BlobCell, JsonCell, JsonDbDump, JsonDbDumpTable, } from "./json-dump-format";

/** Options for {@link dumpDatabaseJson}. */
export interface DumpDatabaseJsonOptions {
  /** Restrict the dump to these manifest tables (default: all). */
  tables?: string[];
}

interface TriggerRow {
  name: string;
  sql: string;
}

/** FTS5 indexes are rebuilt from source tables after rows are replaced. */
const FTS_REBUILD_SQL = [
  `DELETE FROM "messages_fts"`,
  `INSERT INTO messages_fts(rowid, message_id, chat_id, content)
   SELECT rowid, id, chat_id, content_plaintext FROM messages`,
  `DELETE FROM "memories_fts"`,
  `INSERT INTO memories_fts(rowid, memory_id, content)
   SELECT rowid, id, content FROM actor_memories`,
  `DELETE FROM "lore_fts"`,
  `INSERT INTO lore_fts(entry_id, source, keys)
   SELECT id, 'actor', coalesce(keys, '') || ' ' || coalesce(key_groups, '') FROM actor_lore_entries`,
  `INSERT INTO lore_fts(entry_id, source, keys)
   SELECT id, 'world', coalesce(keys, '') || ' ' || coalesce(key_groups, '') FROM world_lore_entries`,
  `DELETE FROM "rag_chunks_fts"`,
  `INSERT INTO rag_chunks_fts(chunk_id, document_id, content)
   SELECT id, document_id, content FROM rag_chunks`,
] as const;

/**
 * Dump all manifest tables (or a selected subset) as a JSON-safe envelope.
 * @param sqlite - migrated bun:sqlite handle
 * @param opts - optional table filter
 * @returns the column-keyed dump envelope
 * @throws {JsonDbDumpError} when a requested table is unknown or a cell cannot be encoded
 */
export function dumpDatabaseJson(
  sqlite: Database,
  opts: DumpDatabaseJsonOptions = {},
): JsonDbDump {
  const requested = opts.tables === undefined ? undefined : new Set(opts.tables,);
  if (requested !== undefined) {
    for (const tableName of requested) {
      if (!SCHEMA.tables.has(tableName,)) {
        throw new JsonDbDumpError(`unknown table "${tableName}"`,);
      }
    }
  }

  const tableNames = requested === undefined
    ? SCHEMA.tableNames
    : SCHEMA.tableNames.filter((tableName,) => requested.has(tableName,));

  const tables: Record<string, JsonDbDumpTable> = {};
  for (const tableName of tableNames) {
    const columns = SCHEMA.columnsOf(tableName,);
    const meta = SCHEMA.tableOf(tableName,).columns;
    const selectColumns = columns.map((column,) => quoteIdent(column,)).join(", ",);
    const rawRows = sqlite.query(
      `SELECT ${selectColumns} FROM ${quoteIdent(tableName,)}`,
    ).all() as Array<Record<string, unknown>>;

    const rows = rawRows.map((rawRow,) => {
      const row: Record<string, JsonCell> = {};
      for (const column of columns) {
        const columnMeta = meta[column];
        if (columnMeta === undefined) {
          throw new JsonDbDumpError(`unknown column "${column}" on table "${tableName}"`,);
        }

        row[column] = encodeCell(rawRow[column], tableName, column, columnMeta,);
      }

      return row;
    },);

    tables[tableName] = { columns, rowCount: rows.length, rows, };
  }

  return {
    format: DUMP_FORMAT,
    version: DUMP_VERSION,
    createdAt: new Date().toISOString(),
    schemaVersion: currentSchemaVersion(),
    tables,
  };
}

function insertTableRows(sqlite: Database, tableName: string, table: JsonDbDumpTable,): void {
  if (table.rows.length === 0) { return; }
  const columnList = table.columns.map((column,) => quoteIdent(column,)).join(", ",);
  const placeholders = table.columns.map(() => "?").join(", ",);
  const statement = sqlite.query(
    `INSERT INTO ${quoteIdent(tableName,)} (${columnList}) VALUES (${placeholders})`,
  );

  for (const row of table.rows) {
    const bindings: SQLQueryBindings[] = table.columns.map((column,) => {
      const cell = row[column];
      if (cell === undefined) {
        throw new JsonDbDumpError(`missing cell "${column}" for table "${tableName}"`,);
      }

      return decodeCell(cell,);
    },);

    statement.run(...bindings,);
  }
}

function rebuildFtsIndexes(sqlite: Database,): void {
  for (const statement of FTS_REBUILD_SQL) {
    sqlite.run(statement,);
  }
}

/**
 * Replace database rows with a validated dump inside one transaction.
 * @param sqlite - migrated bun:sqlite handle
 * @param dump - candidate dump (validated strictly before SQL runs)
 * @throws {JsonDbDumpError} when validation, foreign-key check, or restoration fails
 */
export function restoreJsonDbDump(sqlite: Database, dump: JsonDbDump,): void {
  validateJsonDbDump(dump,);
  const triggers = sqlite.query(
    "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'",
  ).all() as TriggerRow[];

  const tableNames = Object.keys(dump.tables,);
  const fkBefore = sqlite.query("PRAGMA foreign_keys",).get() as { foreign_keys: number } | null;
  const restoreForeignKeys = fkBefore?.foreign_keys === 1;

  sqlite.run("PRAGMA foreign_keys = OFF",);
  try {
    sqlite.run("BEGIN IMMEDIATE",);
    let committed = false;
    try {
      for (const trigger of triggers) {
        sqlite.run(`DROP TRIGGER IF EXISTS ${quoteIdent(trigger.name,)}`,);
      }

      for (const tableName of tableNames) {
        sqlite.run(`DELETE FROM ${quoteIdent(tableName,)}`,);
      }

      for (const [tableName, table,] of Object.entries(dump.tables,)) {
        insertTableRows(sqlite, tableName, table,);
      }

      for (const trigger of triggers) {
        sqlite.run(trigger.sql,);
      }

      const violations = sqlite.query("PRAGMA foreign_key_check",).all();
      if (violations.length > 0) {
        throw new JsonDbDumpError(
          `restored dump violates ${violations.length} foreign key constraint(s)`,
        );
      }

      rebuildFtsIndexes(sqlite,);
      sqlite.run("COMMIT",);
      committed = true;
    } catch (error) {
      if (!committed) {
        try {
          sqlite.run("ROLLBACK",);
        } catch {
          // Transaction already closed; surface the original failure.
        }
      }

      throw error;
    }
  } finally {
    sqlite.run(restoreForeignKeys ? "PRAGMA foreign_keys = ON" : "PRAGMA foreign_keys = OFF",);
  }
}
