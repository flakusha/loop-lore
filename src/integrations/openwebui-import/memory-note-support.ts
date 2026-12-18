// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { jsonParseOr, } from "../../utils";
import type { MemoryRow, NoteRow, } from "./memory-note-types";
import { redactHomePath, } from "./redaction";

const SOURCE = "openwebui" as const;

function hasTable(db: Database, table: string,): boolean {
  const row = db
    .query<{ name: string }, [string,]>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name = ?",
    )
    .get(table,);

  return row !== null;
}

function tableColumns(db: Database, table: string,): Set<string> {
  const rows = db.query<{ name: string }, []>(`PRAGMA table_info("${table}")`,).all();
  return new Set(rows.map((r,) => r.name.toLowerCase()),);
}

function asString(value: unknown,): string | null {
  return typeof value === "string" ? value : null;
}

function asTrimmedString(value: unknown,): string | null {
  if (typeof value !== "string") { return null; }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function normalizeEpoch(value: unknown,): number | null {
  if (typeof value === "number" && Number.isFinite(value,)) {
    // OpenWebUI stores epoch seconds; preserve integer value.
    return Math.trunc(value,);
  }

  if (typeof value === "bigint") { return Number(value,); }
  return null;
}

function parseJsonColumn(value: string | null | undefined,): unknown {
  if (typeof value !== "string" || value.trim() === "") { return null; }
  return jsonParseOr<unknown>(value, null,);
}

function redactRecordStrings(value: unknown, homePath: string | null | undefined, depth = 0,): unknown {
  if (depth > 8) { return null; }
  if (typeof value === "string") { return redactHomePath(value, homePath,); }
  if (value === null || typeof value === "number" || typeof value === "boolean") { return value; }
  if (Array.isArray(value,)) { return value.map((v,) => redactRecordStrings(v, homePath, depth + 1,)); }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v,] of Object.entries(value as Record<string, unknown>,)) {
      out[k] = redactRecordStrings(v, homePath, depth + 1,);
    }

    return out;
  }

  return null;
}

function normalizeMemoryType(value: string | null,): "user" | "context" | "unknown" {
  const v = value?.trim().toLowerCase();
  if (v === "user" || v === "context") { return v; }
  return "unknown";
}

function memoryTags(memoryType: "user" | "context" | "unknown",): string[] {
  const tags = ["openwebui", "memory", `memory_type:${memoryType}`,];
  if (memoryType === "user" || memoryType === "context") { tags.push(memoryType,); }
  return tags;
}

function readMemoryRows(db: Database, userId?: string,): MemoryRow[] {
  if (!hasTable(db, "memory",)) { return []; }
  const cols = tableColumns(db, "memory",);
  if (!cols.has("id",)) { return []; }
  const col = (name: string, alias: string,): string => (cols.has(name,) ? name : `NULL AS ${alias}`);
  const where = userId && cols.has("user_id",) ? " WHERE user_id = ?" : "";
  const sql = `
    SELECT
      ${col("id", "id",)} AS id,
      ${col("user_id", "user_id",)} AS user_id,
      ${col("content", "content",)} AS content,
      ${col("type", "type",)} AS type,
      ${col("path", "path",)} AS path,
      ${col("meta", "meta",)} AS meta,
      ${col("folder_id", "folder_id",)} AS folder_id,
      ${col("created_at", "created_at",)} AS created_at,
      ${col("updated_at", "updated_at",)} AS updated_at
    FROM memory
    ${where}
    ORDER BY id ASC
  `;

  const q = db.query<MemoryRow, [string,] | []>(sql,);
  return userId && cols.has("user_id",) ? q.all(userId,) : q.all();
}

function readNoteRows(db: Database, userId?: string,): NoteRow[] {
  if (!hasTable(db, "note",)) { return []; }
  const cols = tableColumns(db, "note",);
  if (!cols.has("id",)) { return []; }
  const col = (name: string, alias: string,): string => (cols.has(name,) ? name : `NULL AS ${alias}`);
  const where = userId && cols.has("user_id",) ? " WHERE user_id = ?" : "";
  const sql = `
    SELECT
      ${col("id", "id",)} AS id,
      ${col("user_id", "user_id",)} AS user_id,
      ${col("title", "title",)} AS title,
      ${col("data", "data",)} AS data,
      ${col("meta", "meta",)} AS meta,
      ${col("folder_id", "folder_id",)} AS folder_id,
      ${col("created_at", "created_at",)} AS created_at,
      ${col("updated_at", "updated_at",)} AS updated_at
    FROM note
    ${where}
    ORDER BY id ASC
  `;

  const q = db.query<NoteRow, [string,] | []>(sql,);
  return userId && cols.has("user_id",) ? q.all(userId,) : q.all();
}

function isPlainObject(value: unknown,): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value,);
}

function collectTextLeaves(value: unknown, out: string[], depth = 0,): void {
  if (depth > 12 || value === null || value === undefined) { return; }
  if (typeof value === "string") {
    const s = value.trim();
    if (s) { out.push(s,); }
    return;
  }

  if (Array.isArray(value,)) {
    for (const item of value) { collectTextLeaves(item, out, depth + 1,); }
    return;
  }

  if (!isPlainObject(value,)) { return; }

  // Common rich-text shapes: {text:"..."}, {content:[...]}, TipTap/ProseMirror-like nodes.
  if (typeof value.text === "string") {
    out.push(value.text,);
  }

  if (typeof value.md === "string") {
    out.push(value.md,);
  }

  if (typeof value.markdown === "string") {
    out.push(value.markdown,);
  }

  if (Array.isArray(value.content,)) {
    for (const item of value.content) { collectTextLeaves(item, out, depth + 1,); }
  }

  if (Array.isArray(value.children,)) {
    for (const item of value.children) { collectTextLeaves(item, out, depth + 1,); }
  }
}

// Internal helper bundle shared by the text renderer, DB extractor and entry points.
export const memoryNoteSupport = {
  SOURCE,
  asString,
  asTrimmedString,
  collectTextLeaves,
  hasTable,
  isPlainObject,
  memoryTags,
  normalizeEpoch,
  normalizeMemoryType,
  parseJsonColumn,
  readMemoryRows,
  readNoteRows,
  redactRecordStrings,
  tableColumns,
};
