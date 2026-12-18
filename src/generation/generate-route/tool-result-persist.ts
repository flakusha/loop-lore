// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Encryption helper for persisting LLM tool-call results as chat-visible
 * message rows.
 *
 * BUG-tool-call-result-no-frontend-rendering: tool outputs previously lived
 * only in the in-flight LLM conversation and were never persisted, so the
 * structured tool_calls column was dead data and tool errors were invisible
 * in chat history. Row insertion for generation output lives in
 * `persist.ts` (`storeGenerationResult`); tool-result rows are inserted here
 * (`persistToolResults`).
 */

import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import {
  assertChatKeyAvailable,
  encryptMessageContent,
  getSmk,
  isEncryptionEnabled,
} from "../../crypto";
import {
  ContentEncoding,
  MessageContentFormat,
  MessageContentType,
  MessageRole,
  MessageStatus,
  MessageVisibility,
} from "../../db/enums";
import type { DB, } from "../../db/schema";
import { toolCatalogStamp, } from "../../harness/tool-catalog";
import type { ToolExecutionContext, } from "../../plugins/types";
import { indexMessageSearchTokens, } from "../../search";
import { safeJsonStringify, } from "../../utils";
import type { GenerationMessage, } from "../types";

/**
 * Encrypt message content when server-side encryption is enabled.
 * @param root0
 * @param root0.database
 * @param root0.chatId
 * @param root0.actorId
 * @param root0.plaintext
 * @returns The stored (possibly encrypted) content and its key id
 */
export async function encryptStoredContent({
  database,
  chatId,
  actorId,
  plaintext,
}: {
  database: Kysely<DB>;
  chatId: string;
  actorId: string;
  plaintext: string;
},): Promise<{ storedContent: string; storedKeyId: string | null }> {
  await assertChatKeyAvailable(database, chatId,);
  if (!isEncryptionEnabled()) {
    return { storedContent: plaintext, storedKeyId: null, };
  }

  const smk = getSmk()!;
  const enc = await encryptMessageContent({
    database,
    chatId,
    actorId,
    plaintext,
    smk,
  },);

  return { storedContent: enc.storedContent, storedKeyId: enc.keyId, };
}

/** Tool result plus the bubble metadata persisted to `messages.metadata`. */
export interface PersistedToolResult extends GenerationMessage {
  toolName?: string;
  toolError?: boolean;
}

/**
 * Persist each tool result as a `tool_result` row in the `messages` table,
 * following the same server-side encryption path as generated messages and
 * linking the row back to its tool call via `metadata.tool_call_id`.
 * `parent_id` stays null because `executeToolCalls` does not have the
 * assistant message id; rows correlate through `metadata.tool_call_id`.
 * @param ctx
 * @param results
 */
export async function persistToolResults(
  ctx: ToolExecutionContext,
  results: PersistedToolResult[],
): Promise<void> {
  for (const result of results) {
    const toolResultId = randomUUID();
    const { storedContent, storedKeyId, } = await encryptStoredContent({
      database: ctx.db,
      chatId: ctx.chatId,
      actorId: ctx.actorId,
      plaintext: result.content,
    },);

    const metadata = safeJsonStringify({
      tool_call_id: result.tool_call_id ?? null,
      tool_name: result.toolName ?? null,
      tool_error: result.toolError ?? false,
      ...toolCatalogStamp(),
    },);

    await ctx.db
      .insertInto("messages",)
      .values({
        id: toolResultId,
        chat_id: ctx.chatId,
        actor_id: ctx.actorId,
        parent_id: null,
        role: MessageRole.Assistant,
        content: storedContent,
        key_id: storedKeyId,
        content_plaintext: result.content,
        content_type: MessageContentType.ToolResult,
        content_format: MessageContentFormat.Markdown,
        content_encoding: ContentEncoding.Identity,
        status: MessageStatus.Confirmed,
        visibility: MessageVisibility.Visible,
        metadata: metadata.ok ? metadata.value : null,
      },)
      .execute();

    // The mirror above feeds FTS5; blind tokens are only a fallback for rows
    // without one (no-op unless ENABLE_TOKEN_INDEXING=1).
    await indexMessageSearchTokens(ctx.db, {
      messageId: toolResultId,
      chatId: ctx.chatId,
      plaintext: result.content,
      keyId: storedKeyId,
      plaintextMirror: result.content,
    },);
  }
}
