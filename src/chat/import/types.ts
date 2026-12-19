// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type {
  ChatMode,
  ChatType,
  ChatVisibility,
  MessageRole,
  MessageVisibility,
} from "../../db/enums";

/** Formats the importer understands. */
export type ImportFormat =
  | "loop-lore"
  | "sillytavern"
  | "openwebui"
  | "kobold"
  | "jan"
  | "risuai"
  | "characterai"
  | "chub"
  | "agnaistic";

/** Attachment metadata carried by an imported message (asset ids are not trusted). */
export interface ImportedAttachment {
  assetId: string;
  order?: number;
  caption?: string;
  label?: string;
}

/** One message in a normalized import, independent of the source format. */
export interface ImportedMessage {
  role: MessageRole;
  /** Display name of the turn's speaker (ignored for user turns). */
  speaker: string;
  /** True when the turn was authored by the importing user. */
  isUser: boolean;
  content: string;
  /** SQLite UTC timestamp, monotonically increasing in file order. */
  createdAt: string;
  visibility: MessageVisibility;
  /** Source id of this message, when the file carries one. */
  sourceId?: string;
  /** Source id of the parent message, when the file carries one. */
  parentId?: string | null;
  /** Model that produced the message, when the file carries one. */
  modelId?: string | null;
  /** Total token count, when the file carries one. */
  tokenCount?: number | null;
  /** Attachment references from the export; restored only when the asset is owned. */
  attachments?: ImportedAttachment[];
}

/** A chat file parsed into the shape the import service consumes. */
export interface ImportedChat {
  format: ImportFormat;
  name: string;
  type: ChatType;
  mode: ChatMode;
  visibility?: ChatVisibility;
  /** Per-chat Author's Note override; null keeps the actor default. */
  authorNote: string | null;
  /** Chat-level `created_at` from a loop-lore export, normalized; null when absent. */
  createdAt?: string | null;
  messages: ImportedMessage[];
  /** Entries in the file that carried no importable message. */
  skipped: number;
  /** Non-fatal notes surfaced in the response (unsupported fields, ...). */
  warnings: string[];
}

/** Parse outcome: a readable error string instead of an exception. */
export type ImportParseResult =
  | { ok: true; value: ImportedChat }
  | { ok: false; error: string };

/** Outcome of persisting a normalized import. */
export interface ImportChatResult {
  chatId: string;
  name: string;
  format: ImportFormat;
  imported: number;
  skipped: number;
  warnings: string[];
  /** Map of source OpenWebUI/source message id -> created loop-lore message id. */
  sourceMessageIdToMessageId: Record<string, string>;
}
