// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { createHash, } from "node:crypto";
import { memoryNoteSupport, } from "./memory-note-support";
import { extractNoteContentText, renderOpenWebUiMemoryNoteMarkdown, } from "./memory-note-text";
import { MEMORY_NOTE_OPT_IN_WARNING, MEMORY_NOTE_SENSITIVE_WARNING, } from "./memory-note-types";
import type {
  ExtractOpenWebUiMemoriesNotesOptions,
  OpenWebUiImportedMemory,
  OpenWebUiImportedNote,
  OpenWebUiMemoryNoteExtraction,
} from "./memory-note-types";
import { defaultRedactHomePath, redactHomePath, } from "./redaction";

const {
  SOURCE,
  asString,
  asTrimmedString,
  hasTable,
  isPlainObject,
  memoryTags,
  normalizeEpoch,
  normalizeMemoryType,
  parseJsonColumn,
  readMemoryRows,
  readNoteRows,
  redactRecordStrings,
} = memoryNoteSupport;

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
