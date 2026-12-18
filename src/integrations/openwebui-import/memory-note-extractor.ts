// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { createHash, } from "node:crypto";
import { jsonParseOr, safeJsonStringify, } from "../../utils";
import {
  defaultRedactHomePath,
  OpenWebUiImportError,
  redactHomePath,
} from "./redaction";
import { openReadOnlySqlite, readOpenWebUiSource, } from "./source-reader";
import type { OpenWebUiSourceManifest, ReadOpenWebUiSourceOptions, } from "./types";

const SOURCE = "openwebui" as const;

export const MEMORY_NOTE_OPT_IN_WARNING =
  "Memories/notes import skipped (opt-in not enabled). Pass optIn/includeMemories/includeNotes to extract.";
export const MEMORY_NOTE_SENSITIVE_WARNING =
  "OpenWebUI memories/notes may contain personal or sensitive data; review before using.";

export interface OpenWebUiImportedMemory {
  kind: "memory";
  source: "openwebui";
  sourceId: string;
  sourceUserId: string | null;
  content: string;
  /** OpenWebUI memory type (`user`, `context`, or unknown). */
  memoryType: "user" | "context" | "unknown";
  /** Tags/metadata derived from memory type (includes `memory_type:*`). */
  tags: string[];
  meta: Record<string, unknown> | null;
  path: string | null;
  folderId: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  contentHash: string;
}

export interface OpenWebUiImportedNote {
  kind: "note";
  source: "openwebui";
  sourceId: string;
  sourceUserId: string | null;
  title: string;
  /** Plain text/markdown extracted from `data.content` where possible. */
  contentText: string;
  contentFormat: "text" | "markdown" | "json" | "empty";
  meta: Record<string, unknown> | null;
  folderId: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  contentHash: string;
}

export interface OpenWebUiMemoryNoteExtraction {
  memories: OpenWebUiImportedMemory[];
  notes: OpenWebUiImportedNote[];
  warnings: string[];
  /** True when any memory/note opt-in was requested. */
  optIn: boolean;
  /** Reviewable markdown bundle (data only, no DB writes). */
  markdown: string;
}

export interface ExtractOpenWebUiMemoriesNotesOptions {
  /** Explicit opt-in for memory rows. */
  includeMemories?: boolean;
  /** Explicit opt-in for note rows. */
  includeNotes?: boolean;
  /** Convenience: enables both memory and note extraction. */
  optIn?: boolean;
  /** Restrict to one OpenWebUI user id. */
  userId?: string;
  /** Home path to redact from emitted strings. Default: `process.env.HOME`. Pass `null` to disable. */
  homePath?: string | null;
}

export interface ReadOpenWebUiMemoriesNotesResult extends OpenWebUiMemoryNoteExtraction {
  manifest: OpenWebUiSourceManifest;
  sourceRoot: string;
  snapshotPath: string;
  cleanup: () => void;
}

interface MemoryRow {
  id: string;
  user_id: string | null;
  content: string | null;
  type: string | null;
  path: string | null;
  meta: string | null;
  folder_id: string | null;
  created_at: number | null;
  updated_at: number | null;
}

interface NoteRow {
  id: string;
  user_id: string | null;
  title: string | null;
  data: string | null;
  meta: string | null;
  folder_id: string | null;
  created_at: number | null;
  updated_at: number | null;
}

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

/**
 * Extract plain text/markdown from an OpenWebUI note `data.content` payload.
 * Keeps this deterministic and reviewable; never executes or interprets markup.
 */
export function extractNoteContentText(dataRaw: unknown,): {
  contentText: string;
  contentFormat: "text" | "markdown" | "json" | "empty";
} {
  const data = isPlainObject(dataRaw,) ? dataRaw : null;
  const content = data ? data.content : dataRaw;

  if (typeof content === "string") {
    const text = content.trim();
    if (!text) { return { contentText: "", contentFormat: "empty", }; }
    // Heuristic: common markdown markers.
    const looksMarkdown = /(^#{1,6}\s)|(^[-*]\s)|(^\d+\.\s)|(\[[^\]]+\]\([^)]+\))|(```)/m.test(text,);
    return { contentText: text, contentFormat: looksMarkdown ? "markdown" : "text", };
  }

  if (content === null || content === undefined) {
    // Some installs may store text directly in other keys.
    if (data && typeof data.text === "string" && data.text.trim()) {
      return { contentText: data.text.trim(), contentFormat: "text", };
    }

    return { contentText: "", contentFormat: "empty", };
  }

  if (isPlainObject(content,) || Array.isArray(content,)) {
    const leaves: string[] = [];
    collectTextLeaves(content, leaves, 0,);
    const joined = leaves
      .join("\n",)
      .replace(/\n{3,}/g, "\n\n",)
      .trim();

    if (joined) {
      const looksMarkdown = /(^#{1,6}\s)|(^[-*]\s)|(^\d+\.\s)|(\[[^\]]+\]\([^)]+\))|(```)/m.test(
        joined,
      );

      return { contentText: joined, contentFormat: looksMarkdown ? "markdown" : "text", };
    }

    // Fallback: keep a reviewable JSON rendering.
    const stringified = safeJsonStringify(content, 2,);
    return {
      contentText: stringified.ok ? stringified.value : "[unserializable content]",
      contentFormat: "json",
    };
  }

  return { contentText: "", contentFormat: "empty", };
}

/**
 * Render a reviewable markdown bundle for imported memories/notes.
 * Data only; no DB writes, no secrets by default (paths already redacted by caller).
 */
export function renderOpenWebUiMemoryNoteMarkdown(extraction: {
  memories: readonly OpenWebUiImportedMemory[];
  notes: readonly OpenWebUiImportedNote[];
  warnings: readonly string[];
  optIn: boolean;
},): string {
  const lines: string[] = [];
  lines.push("# OpenWebUI Memories/Notes Import (review bundle)", "",);
  lines.push(`- opt_in: ${extraction.optIn ? "true" : "false"}`,);
  lines.push(`- memories: ${extraction.memories.length}`,);
  lines.push(`- notes: ${extraction.notes.length}`,);
  lines.push("", "## Warnings", "",);
  if (extraction.warnings.length === 0) {
    lines.push("- (none)",);
  } else {
    for (const w of extraction.warnings) { lines.push(`- ${w}`,); }
  }

  lines.push("", "## Memories", "",);
  if (extraction.memories.length === 0) {
    lines.push("_No memories imported._", "",);
  } else {
    for (const m of extraction.memories) {
      lines.push(`### Memory ${m.sourceId}`, "",);
      lines.push(`- source: ${m.source}`,);
      lines.push(`- source_id: ${m.sourceId}`,);
      lines.push(`- source_user_id: ${m.sourceUserId ?? ""}`,);
      lines.push(`- memory_type: ${m.memoryType}`,);
      lines.push(`- tags: ${m.tags.join(", ",)}`,);
      lines.push(`- folder_id: ${m.folderId ?? ""}`,);
      lines.push(`- created_at: ${m.createdAt ?? ""}`,);
      lines.push(`- updated_at: ${m.updatedAt ?? ""}`,);
      lines.push(`- content_hash: ${m.contentHash}`,);
      lines.push("", "```text", m.content, "```", "",);
    }
  }

  lines.push("## Notes", "",);
  if (extraction.notes.length === 0) {
    lines.push("_No notes imported._", "",);
  } else {
    for (const n of extraction.notes) {
      lines.push(`### Note ${n.sourceId}${n.title ? ` - ${n.title}` : ""}`, "",);
      lines.push(`- source: ${n.source}`,);
      lines.push(`- source_id: ${n.sourceId}`,);
      lines.push(`- source_user_id: ${n.sourceUserId ?? ""}`,);
      lines.push(`- title: ${n.title}`,);
      lines.push(`- folder_id: ${n.folderId ?? ""}`,);
      lines.push(`- created_at: ${n.createdAt ?? ""}`,);
      lines.push(`- updated_at: ${n.updatedAt ?? ""}`,);
      lines.push(`- content_hash: ${n.contentHash}`,);
      lines.push(`- content_format: ${n.contentFormat}`,);
      lines.push("", "````text", n.contentText, "````", "",);
    }
  }

  return lines.join("\n",);
}

/**
 * Extract OpenWebUI memories/notes from a read-only DB.
 * Opt-in only: without includeMemories/includeNotes/optIn, returns zero records.
 */
export function extractOpenWebUiMemoriesNotesFromDb(
  db: Database,
  opts: ExtractOpenWebUiMemoriesNotesOptions = {},
): OpenWebUiMemoryNoteExtraction {
  const homePath = opts.homePath === undefined ? (defaultRedactHomePath() ?? undefined) : opts.homePath;
  const includeMemories = opts.optIn === true || opts.includeMemories === true;
  const includeNotes = opts.optIn === true || opts.includeNotes === true;
  const optIn = includeMemories || includeNotes;
  const warnings: string[] = [];

  if (!optIn) {
    warnings.push(MEMORY_NOTE_OPT_IN_WARNING,);
    const empty: OpenWebUiMemoryNoteExtraction = {
      memories: [],
      notes: [],
      warnings,
      optIn: false,
      markdown: "",
    };

    empty.markdown = renderOpenWebUiMemoryNoteMarkdown(empty,);
    return empty;
  }

  warnings.push(MEMORY_NOTE_SENSITIVE_WARNING,);

  const memories: OpenWebUiImportedMemory[] = [];
  const notes: OpenWebUiImportedNote[] = [];

  if (includeMemories) {
    if (!hasTable(db, "memory",)) {
      warnings.push("OpenWebUI memory table is missing; no memories imported.",);
    } else {
      const seen = new Set<string>();
      for (const row of readMemoryRows(db, opts.userId,)) {
        const sourceId = asTrimmedString(row.id,);
        if (!sourceId) {
          warnings.push("Skipped memory row with missing id.",);
          continue;
        }

        const content = (typeof row.content === "string" ? redactHomePath(row.content, homePath,) : "")
          .trim();

        if (!content) {
          warnings.push(`Skipped empty memory ${sourceId}.`,);
          continue;
        }

        const hash = createHash("sha256",).update(content, "utf8",).digest("hex",);
        if (seen.has(hash,)) {
          warnings.push(`Skipped duplicate memory ${sourceId} (content hash ${hash.slice(0, 12,)}).`,);
          continue;
        }

        seen.add(hash,);

        const memoryType = normalizeMemoryType(asString(row.type,),);
        const metaRaw = parseJsonColumn(row.meta,);
        const meta = isPlainObject(metaRaw,)
          ? redactRecordStrings(metaRaw, homePath,) as Record<string, unknown>
          : null;

        const path = asTrimmedString(row.path,);
        memories.push({
          kind: "memory",
          source: SOURCE,
          sourceId,
          sourceUserId: asTrimmedString(row.user_id,) ?? null,
          content,
          memoryType,
          tags: memoryTags(memoryType,),
          meta,
          path: path === null ? null : redactHomePath(path, homePath,),
          folderId: asTrimmedString(row.folder_id,) ?? null,
          createdAt: normalizeEpoch(row.created_at,),
          updatedAt: normalizeEpoch(row.updated_at,),
          contentHash: hash,
        },);
      }
    }
  }

  if (includeNotes) {
    if (!hasTable(db, "note",)) {
      warnings.push("OpenWebUI note table is missing; no notes imported.",);
    } else {
      const seen = new Set<string>();
      for (const row of readNoteRows(db, opts.userId,)) {
        const sourceId = asTrimmedString(row.id,);
        if (!sourceId) {
          warnings.push("Skipped note row with missing id.",);
          continue;
        }

        const dataRaw = parseJsonColumn(row.data,);
        const extracted = extractNoteContentText(dataRaw,);
        const contentText = (extracted.contentText ? redactHomePath(extracted.contentText, homePath,) : "")
          .trim();

        if (!contentText) {
          warnings.push(`Skipped empty note ${sourceId}.`,);
          continue;
        }

        const hash = createHash("sha256",).update(contentText, "utf8",).digest("hex",);
        if (seen.has(hash,)) {
          warnings.push(`Skipped duplicate note ${sourceId} (content hash ${hash.slice(0, 12,)}).`,);
          continue;
        }

        seen.add(hash,);

        const metaRaw = parseJsonColumn(row.meta,);
        const meta = isPlainObject(metaRaw,)
          ? redactRecordStrings(metaRaw, homePath,) as Record<string, unknown>
          : null;

        const title = asTrimmedString(row.title,);
        notes.push({
          kind: "note",
          source: SOURCE,
          sourceId,
          sourceUserId: asTrimmedString(row.user_id,) ?? null,
          title: title === null ? "" : redactHomePath(title, homePath,),
          contentText,
          contentFormat: extracted.contentFormat,
          meta,
          folderId: asTrimmedString(row.folder_id,) ?? null,
          createdAt: normalizeEpoch(row.created_at,),
          updatedAt: normalizeEpoch(row.updated_at,),
          contentHash: hash,
        },);
      }
    }
  }

  memories.sort((a, b,) =>
    a.sourceId.localeCompare(b.sourceId,) ||
    (a.createdAt ?? Number.MAX_SAFE_INTEGER) - (b.createdAt ?? Number.MAX_SAFE_INTEGER) ||
    a.contentHash.localeCompare(b.contentHash,)
  );

  notes.sort((a, b,) =>
    a.sourceId.localeCompare(b.sourceId,) ||
    (a.createdAt ?? Number.MAX_SAFE_INTEGER) - (b.createdAt ?? Number.MAX_SAFE_INTEGER) ||
    a.contentHash.localeCompare(b.contentHash,)
  );

  const result: OpenWebUiMemoryNoteExtraction = {
    memories,
    notes,
    warnings,
    optIn,
    markdown: "",
  };

  result.markdown = renderOpenWebUiMemoryNoteMarkdown(result,);
  return result;
}

/**
 * Extract memories/notes from a read-only OpenWebUI snapshot DB path.
 */
export function extractOpenWebUiMemoriesNotesFromSnapshot(
  snapshotPath: string,
  opts: ExtractOpenWebUiMemoriesNotesOptions = {},
): OpenWebUiMemoryNoteExtraction {
  const db = openReadOnlySqlite(snapshotPath,);
  try {
    return extractOpenWebUiMemoriesNotesFromDb(db, opts,);
  } finally {
    db.close();
  }
}

/**
 * Extract memories/notes from either an open read-only Database or a snapshot path.
 */
export function extractOpenWebUiMemoriesNotes(
  source: Database | string,
  opts: ExtractOpenWebUiMemoriesNotesOptions = {},
): OpenWebUiMemoryNoteExtraction {
  if (typeof source === "string") {
    return extractOpenWebUiMemoriesNotesFromSnapshot(source, opts,);
  }

  return extractOpenWebUiMemoriesNotesFromDb(source, opts,);
}

/**
 * Snapshot an OpenWebUI source and extract memories/notes (opt-in).
 * Caller owns cleanup().
 * @throws {OpenWebUiImportError} When source validation, snapshotting, or extraction fails.
 */
export function readOpenWebUiMemoriesNotes(
  sourceRootInput: string,
  opts: ReadOpenWebUiSourceOptions & ExtractOpenWebUiMemoriesNotesOptions = {},
): ReadOpenWebUiMemoriesNotesResult {
  const source = readOpenWebUiSource(sourceRootInput, {
    redactHomePath: opts.redactHomePath,
    tmpDir: opts.tmpDir,
  },);

  const db = openReadOnlySqlite(source.snapshotPath,);
  try {
    const extracted = extractOpenWebUiMemoriesNotesFromDb(db, opts,);
    return {
      ...extracted,
      manifest: source.manifest,
      sourceRoot: source.sourceRoot,
      snapshotPath: source.snapshotPath,
      cleanup: source.cleanup,
    };
  } catch (error) {
    try {
      source.cleanup();
    } catch {
      // preserve original error
    }

    if (error instanceof OpenWebUiImportError) { throw error; }
    throw new OpenWebUiImportError(
      "Failed to extract OpenWebUI memories/notes",
      error instanceof Error ? error.message : String(error,),
    );
  } finally {
    db.close();
  }
}
