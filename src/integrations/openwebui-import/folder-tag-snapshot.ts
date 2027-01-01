// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { extractOpenWebUiFoldersAndTagsFromDb, } from "./folder-tag-db";
import type {
  ExtractOpenWebUiFoldersAndTagsOptions,
  OpenWebUiFolderTagExtraction,
  ReadOpenWebUiFoldersAndTagsResult,
} from "./folder-tag-types";
import { openReadOnlySqlite, readOpenWebUiSource, } from "./source-reader";
import type { ReadOpenWebUiSourceOptions, } from "./types";

/**
 * Extract folders/tags from a read-only snapshot DB path.
 */
export function extractOpenWebUiFoldersAndTagsFromSnapshot(
  snapshotPath: string,
  opts: ExtractOpenWebUiFoldersAndTagsOptions = {},
): OpenWebUiFolderTagExtraction {
  const db = openReadOnlySqlite(snapshotPath,);
  try {
    return extractOpenWebUiFoldersAndTagsFromDb(db, opts,);
  } finally {
    db.close();
  }
}

/**
 * Extract folders/tags from either an open read-only Database or a snapshot path.
 * (Convenience form named in the S4 ticket.)
 */
export function extractOpenWebUiFoldersAndTags(
  source: Database | string,
  opts: ExtractOpenWebUiFoldersAndTagsOptions = {},
): OpenWebUiFolderTagExtraction {
  if (typeof source === "string") {
    return extractOpenWebUiFoldersAndTagsFromSnapshot(source, opts,);
  }

  return extractOpenWebUiFoldersAndTagsFromDb(source, opts,);
}

/**
 * Snapshot an OpenWebUI source and extract folders/tags/chat-tag links.
 *
 * Caller must invoke `cleanup()` when done with the returned snapshot.
 * @throws {OpenWebUiImportError} When source validation, snapshotting, or database open/read fails.
 */
export function readOpenWebUiFoldersAndTags(
  sourceRootInput: string,
  opts: ReadOpenWebUiSourceOptions & ExtractOpenWebUiFoldersAndTagsOptions = {},
): ReadOpenWebUiFoldersAndTagsResult {
  const source = readOpenWebUiSource(sourceRootInput, opts,);
  let db: Database | null = null;
  try {
    db = openReadOnlySqlite(source.snapshotPath,);
    const extracted = extractOpenWebUiFoldersAndTagsFromDb(db, opts,);
    return {
      ...extracted,
      manifest: source.manifest,
      sourceRoot: source.sourceRoot,
      snapshotPath: source.snapshotPath,
      cleanup: source.cleanup,
    };
  } catch (error) {
    try {
      db?.close();
    } catch { /* ignore secondary close failure */ }

    source.cleanup();
    throw error;
  } finally {
    try {
      db?.close();
    } catch { /* already closed */ }
  }
}
