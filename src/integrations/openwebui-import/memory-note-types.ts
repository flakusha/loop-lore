// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { OpenWebUiSourceManifest, } from "./types";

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

export interface MemoryRow {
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

export interface NoteRow {
  id: string;
  user_id: string | null;
  title: string | null;
  data: string | null;
  meta: string | null;
  folder_id: string | null;
  created_at: number | null;
  updated_at: number | null;
}
