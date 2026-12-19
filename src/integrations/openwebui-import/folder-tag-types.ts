// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { OpenWebUiSourceManifest, } from "./types";

export interface OpenWebUiFolderInertData {
  /** Present when folder.data.system_prompt was set. INERT - never auto-applied (S5 boundary). */
  systemPrompt: string | null;
  /** Folder-default model ids from OpenWebUI (provenance only, inert). */
  modelIds: string[];
}

export interface OpenWebUiImportedFolder {
  /** Deterministic source OpenWebUI folder id. */
  sourceFolderId: string;
  name: string;
  parentSourceFolderId: string | null;
  /** Full folder path from root, e.g. "Parent/Child". */
  path: string;
  /**
   * Inert OpenWebUI folder payload. MUST NOT be auto-applied.
   * Sensitive/system-prompt content is preserved only as opt-in provenance (S5 boundary).
   */
  inertData: OpenWebUiFolderInertData;
}

export interface OpenWebUiImportedTag {
  /** Deterministic normalized key (trimmed + lowercased). */
  key: string;
  /** Canonical display name (deterministic: first by normalized-key/name/id sort, case-preserved). */
  name: string;
  /** Source OpenWebUI tag ids mapped to this normalized tag (deterministic order). */
  sourceTagIds: string[];
}

export interface OpenWebUiChatTagLink {
  /** Source OpenWebUI chat id. */
  sourceChatId: string;
  /** Normalized tag key. */
  tagKey: string;
  /** Canonical tag display name. */
  tagName: string;
}

export interface OpenWebUiChatFolderProvenance {
  sourceChatId: string;
  folder: {
    sourceFolderId: string;
    name: string;
    path: string;
  } | null;
  tagKeys: string[];
  tagNames: string[];
}

export interface OpenWebUiFolderTagExtraction {
  tags: OpenWebUiImportedTag[];
  chatTagLinks: OpenWebUiChatTagLink[];
  folders: OpenWebUiImportedFolder[];
  /** Per-chat provenance for chats that have a folder assignment or any chat tag link. */
  chatProvenance: OpenWebUiChatFolderProvenance[];
  warnings: string[];
}

export interface ExtractOpenWebUiFoldersAndTagsOptions {
  /** Optional: limit to a single OpenWebUI user_id. */
  userId?: string;
}

export interface ReadOpenWebUiFoldersAndTagsResult extends OpenWebUiFolderTagExtraction {
  manifest: OpenWebUiSourceManifest;
  sourceRoot: string;
  snapshotPath: string;
  cleanup: () => void;
}

export interface FolderRow {
  id: string;
  parentId: string | null;
  name: string;
  userId: string | null;
  dataRaw: string | null;
}

export interface TagRow {
  id: string;
  name: string;
  userId: string | null;
}

export interface ResourceTagRow {
  resourceType: string;
  resourceId: string;
  tagId: string;
  userId: string | null;
}

export interface ChatRow {
  id: string;
  folderId: string | null;
}
