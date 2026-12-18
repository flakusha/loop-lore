// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { extractOpenWebUiMemoriesNotesFromDb, } from "./memory-note-db";
import type {
  ExtractOpenWebUiMemoriesNotesOptions,
  OpenWebUiMemoryNoteExtraction,
  ReadOpenWebUiMemoriesNotesResult,
} from "./memory-note-types";
import { OpenWebUiImportError, } from "./redaction";
import { openReadOnlySqlite, readOpenWebUiSource, } from "./source-reader";
import type { ReadOpenWebUiSourceOptions, } from "./types";

export { extractOpenWebUiMemoriesNotesFromDb, } from "./memory-note-db";
export { extractNoteContentText, renderOpenWebUiMemoryNoteMarkdown, } from "./memory-note-text";
export {
  MEMORY_NOTE_OPT_IN_WARNING,
  MEMORY_NOTE_SENSITIVE_WARNING,
} from "./memory-note-types";
export type {
  ExtractOpenWebUiMemoriesNotesOptions,
  OpenWebUiImportedMemory,
  OpenWebUiImportedNote,
  OpenWebUiMemoryNoteExtraction,
  ReadOpenWebUiMemoriesNotesResult,
} from "./memory-note-types";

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
