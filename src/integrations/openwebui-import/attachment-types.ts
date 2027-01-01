// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { Buffer, } from "node:buffer";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";

export interface RelinkOpenWebUiAttachmentsParams {
  database: Kysely<DB>;
  config: Config;
  uploadDir: string;
  userId: string;
  chatId: string;
  /** Real source root (unredacted) from S0. */
  sourceRoot: string;
  /** Real snapshot DB path (unredacted) from S0. */
  snapshotPath: string;
  /** OpenWebUI chat id being imported. */
  sourceChatId: string;
  /** OpenWebUI chat_message.id -> created loop-lore message.id. */
  messageIdBySourceId: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
}

export interface OpenWebUiAttachmentRelinkResult {
  importedAssets: number;
  linkedAttachments: number;
  skipped: number;
  warnings: string[];
  /** source file id -> created/existing asset id */
  assetIdBySourceFileId: Record<string, string>;
}

export interface FileRow {
  id: string;
  filename: string | null;
  path: string | null;
  meta: string | null;
  hash: string | null;
}

export interface ChatFileRow {
  file_id: string;
  message_id: string | null;
}

export interface ChatMessageRow {
  id: string;
  content: string | null;
  files: string | null;
}

export interface InlineImage {
  dataUrl: string;
  mime: string;
  bytes: Buffer;
}
