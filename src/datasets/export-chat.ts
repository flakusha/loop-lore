// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * DB read wrapper for the chat-derived SFT dataset export (D1).
 *
 * Authorization reuses the strict chat-settings gate (owner/GM/admin only);
 * content collection reuses `collectChatExport` so encryption/decryption
 * handling stays single-sourced. Read-only: no persistence.
 */
import type { Kysely, } from "kysely";
import { checkChatSettingsAccess, type ServiceError, } from "../chat/service";
import type { Config, } from "../config/schema";
import { MessageContentType, MessageStatus, MessageVisibility, } from "../db/enums";
import type { DB, } from "../db/schema";
import { collectChatExport, } from "../routes/chat-export/collect";
import { buildSftDataset, type DatasetSourceMessage, } from "./build";
import {
  type DatasetManifest,
  MAX_DATASET_MESSAGE_IDS,
  MAX_ID_CHARS,
  serializeSftJsonl,
  type SftRow,
} from "./types";

/** Options for one chat dataset export. */
export interface ChatDatasetExportOptions {
  /** Optional bounded subset of source message ids. */
  messageIds?: readonly string[];
}

/** Deterministic export payload returned on success. */
export interface ChatDatasetExport {
  manifest: DatasetManifest;
  rows: SftRow[];
  jsonl: string;
}

/** Result union for the chat dataset export service. */
export type ChatDatasetExportResult =
  | { ok: true; dataset: ChatDatasetExport }
  | { ok: false; error: ServiceError };

/**
 * Build a read-only SFT dataset export for a chat.
 * @param database - Kysely handle (reads only)
 * @param chatId - source chat id
 * @param userId - authenticated requester
 * @param userRole - requester role for the admin override
 * @param config - optional config for render-time regex transforms
 * @param options - optional message id subset
 * @returns deterministic manifest + rows + JSONL, or a ServiceError
 */
export async function exportChatDataset(
  database: Kysely<DB>,
  chatId: string,
  userId: string,
  userRole: string | null | undefined,
  config?: Config,
  options?: ChatDatasetExportOptions,
): Promise<ChatDatasetExportResult> {
  const messageIds = options?.messageIds;
  if (messageIds !== undefined) {
    if (messageIds.length > MAX_DATASET_MESSAGE_IDS) {
      return {
        ok: false,
        error: { code: "bad_request", message: `messageIds exceeds ${MAX_DATASET_MESSAGE_IDS} entries`, },
      };
    }

    for (const id of messageIds) {
      if (typeof id !== "string" || id === "" || id.trim() !== id || id.length > MAX_ID_CHARS) {
        return { ok: false, error: { code: "bad_request", message: "messageIds must be valid identifiers", }, };
      }
    }
  }

  const access = await checkChatSettingsAccess(database, chatId, userId, userRole,);
  if (!access.ok) { return access; }

  const data = await collectChatExport(database, chatId, config, messageIds,);
  if (!data) {
    return { ok: false, error: { code: "not_found", message: "Chat not found", }, };
  }

  const contentTypes = new Map<string, string>();
  if (data.messages.length > 0) {
    const rows = await database
      .selectFrom("messages",)
      .select(["id", "content_type",],)
      .where("chat_id", "=", chatId,)
      .where("id", "in", Array.from(data.messages, (m,) => m.id,),)
      .execute();

    for (const row of rows) {
      contentTypes.set(row.id, row.content_type,);
    }
  }

  const sourceMessages: DatasetSourceMessage[] = Array.from(data.messages, (message,) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    created_at: message.created_at,
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
    content_type: contentTypes.get(message.id,) ?? MessageContentType.Text,
  }),);

  const { manifest, rows, } = buildSftDataset(chatId, sourceMessages,);
  const jsonl = serializeSftJsonl(rows,);
  return { ok: true, dataset: { manifest, rows, jsonl, }, };
}
