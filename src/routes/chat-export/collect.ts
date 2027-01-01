// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { MessageRole, MessageStatus, MessageVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { exportMessageRowsQuery, } from "../export-shared/chats";
import { resolveMessageContentForRender, } from "../messages/render-message-content";
import { parseStoredAttachments, } from "./format";
import type { MessageData, } from "./types";

/** Chat row plus the exportable messages, or null when the chat is gone. */
export interface ChatExportData {
  chat: {
    id: string;
    name: string;
    type: string;
    mode: string;
    created_at: string;
    author_note: string | null;
  };
  messages: MessageData[];
}

/**
 * Load a chat and its confirmed, visible messages for export.
 * @param database
 * @param chatId
 * @param config
 * @param messageIds - restrict to these message ids (bulk selection)
 * @returns the export data, or null when the chat does not exist
 */
export async function collectChatExport(
  database: Kysely<DB>,
  chatId: string,
  config: Config | undefined,
  messageIds?: readonly string[],
): Promise<ChatExportData | null> {
  const chat = await database
    .selectFrom("chats",)
    .select(["id", "name", "type", "mode", "created_at", "author_note",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (!chat) { return null; }

  let query = exportMessageRowsQuery(database, chatId,)
    .where("messages.status", "=", MessageStatus.Confirmed,)
    .where("messages.visibility", "=", MessageVisibility.Visible,)
    .where("messages.role", "in", [MessageRole.User, MessageRole.Assistant, MessageRole.Character,],);

  if (messageIds) {
    query = query.where("messages.id", "in", [...new Set(messageIds,),],);
  }

  const rows = await query.orderBy("messages.created_at", "asc",).execute();

  // Resolve message bodies to plaintext via the shared helper so exports
  // carry decoded text - never raw ciphertext (data leak) nor base64 gzip
  // (which would be opaque to importers and silently inflate file sizes).
  // BUG-regex-transform-runs-at-store-time-not-render-time: mirror the
  // render-time transform pipeline so an exported file matches what
  // the user sees in the UI for the current config.
  const regexTransforms = config?.generation?.regexTransforms ?? [];
  const messages: MessageData[] = [];
  for (const row of rows) {
    let content: string;
    try {
      content = await resolveMessageContentForRender(database, row, regexTransforms,);
    } catch {
      content = "[Encrypted — unable to decrypt]";
    }

    messages.push({
      id: row.id,
      content,
      role: row.role,
      created_at: row.created_at,
      display_name: row.display_name,
      model_id: row.model_id,
      token_count_total: row.token_count_total,
      attachments: parseStoredAttachments(row.attachments,),
    },);
  }

  return { chat, messages, };
}
