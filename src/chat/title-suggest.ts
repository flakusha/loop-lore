// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat Title Suggestions
 *
 * Advisory-only AUX titles for untitled chats. Never throws, never blocks
 * the chat path — callers fire-and-forget and fall back to the rule-based
 * title when AUX is unavailable.
 */
import type { Kysely, } from "kysely";
import { callAux, } from "../aux-pipeline";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import type { GenerationMessage, } from "../generation/gen-types-options";
import { getLogger, } from "../logger";
import { resolveSystemPrompt, } from "../prompts";
import { asError, } from "../utils";

const FALLBACK_TITLE = "New chat";
const FALLBACK_MAX = 40;
const AUX_MAX = 60;

/**
 * Rule-based fallback title: trim, collapse whitespace, slice to 40 chars
 * with an ellipsis when longer, "New chat" on empty.
 * @param text - First message text (or any raw input)
 * @returns {string}
 */
export function deriveChatTitleFallback(text: string,): string {
  const collapsed = text.replace(/\s+/g, " ",).trim();
  if (!collapsed) { return FALLBACK_TITLE; }
  return collapsed.length <= FALLBACK_MAX ? collapsed : `${collapsed.slice(0, FALLBACK_MAX,)}…`;
}

/**
 * Suggest a short chat title via the shared AUX runner. Returns trimmed AUX
 * content (capped at 60 chars) or the rule-based fallback on null/throw.
 * Advisory-only: never rejects — fire-and-forget callers need no `.catch`.
 * @param args - Config, db, optional user/chat ids, and the first message
 * @param args.config
 * @param args.db
 * @param args.userId
 * @param args.chatId
 * @param args.firstMessage
 * @returns {Promise<string>}
 */
export async function suggestChatTitle(args: {
  config: Config;
  db: Kysely<DB>;
  userId?: string;
  chatId?: string;
  firstMessage: string;
},): Promise<string> {
  const fallback = deriveChatTitleFallback(args.firstMessage,);
  try {
    const messages: GenerationMessage[] = [
      { role: "system", content: resolveSystemPrompt(args.config.templates?.llm, "chatTitle",), },
      { role: "user", content: args.firstMessage, },
    ];

    const result = await callAux("chat-title", args.config, args.db, messages, {
      userId: args.userId,
      chatId: args.chatId,
    },);

    const title = result?.content.trim();
    if (!title) { return fallback; }
    return title.length <= AUX_MAX ? title : `${title.slice(0, AUX_MAX,)}…`;
  } catch (error) {
    getLogger()
      .child({ module: "chat-title", },)
      .debug("chat title suggestion failed, using fallback", {
        error: asError(error,).message,
      },);

    return fallback;
  }
}

/**
 * Placeholder names marking a chat as untitled. Mirrors transitions.autoRenameChat.
 * @param {string | null} name
 * @returns {boolean}
 */
export function isUntitledChatName(name: string | null,): boolean {
  return name === null || name === "New Chat" || name === "";
}

/**
 * Advisory first-message title for untitled non-direct chats. Direct chats
 * keep the rule-based auto-rename (character + location); group/solo chats
 * otherwise keep the placeholder forever. Never rejects — skips titled or
 * direct chats, logs update failures.
 * @param args - Config, db, chat/user ids, the chat record, first message
 * @param args.config
 * @param args.db
 * @param args.chatId
 * @param args.userId
 * @param args.chatRecord
 * @param args.firstMessage
 * @returns {Promise<void>}
 */
export async function titleUntitledChatFromFirstMessage(args: {
  config: Config;
  db: Kysely<DB>;
  chatId: string;
  userId?: string;
  chatRecord: { name: string | null; mode: string | null } | undefined;
  firstMessage: string;
},): Promise<void> {
  const record = args.chatRecord;
  if (!record || !isUntitledChatName(record.name,)) { return; }
  if (record.mode === "direct") { return; }
  try {
    const title = await suggestChatTitle({
      config: args.config,
      db: args.db,
      userId: args.userId,
      chatId: args.chatId,
      firstMessage: args.firstMessage,
    },);

    // CAS on the untitled name: a user rename during the AUX call wins.
    await args.db
      .updateTable("chats",)
      .set({ name: title, updated_at: new Date().toISOString(), },)
      .where("id", "=", args.chatId,)
      .where((eb,) =>
        record.name === null
          ? eb("name", "is", null,)
          : eb("name", "in", [record.name, "", "New Chat",],)
      )
      .execute();
  } catch (error) {
    getLogger()
      .child({ module: "chat-title", },)
      .debug("chat title update failed, keeping placeholder", {
        error: asError(error,).message,
      },);
  }
}
