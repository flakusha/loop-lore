// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat history section — recent confirmed, visible messages, sliced to the
 * token budget (approx 4 chars per token).
 *
 * Reads the most recent N rows from the DB (DESC + LIMIT) and reverses to
 * chronological order. The previous ASC + LIMIT strategy silently dropped
 * the newest turns on long chats because chatHistory is PRIORITY=0 and
 * never dropped by dropOverBudgetSections.
 *
 * Decrypts encrypted message bodies before feeding them to the LLM so prior
 * turns never reach the prompt as ciphertext (a data-leak + prompt-quality bug).
 */
import { isSpoilerScopeActive, resolveSpoilerScope, UNRESTRICTED_SPOILER_SCOPE, } from "../../../chat/spoiler-free";
import { estimateTokens, } from "../../../chat/token-utils";
import { MessageContentType, MessageRole, MessageStatus, MessageVisibility, } from "../../../db/enums";
import type { GenerationMessage, } from "../../../generation/gen-types-options";
import { getChildLogger, } from "../../../logger";
import { resolveMessageContent, } from "../../../routes/messages/helpers";
import { wrapSection, } from "../../xml-utils";
import type { SectionBuilder, } from "../types";

/**
 * Chat purpose whose messages must never feed the LLM (epic-chat-privacy).
 * `chats.purpose` is free text, so this is compared against the literal — the
 * `ChatPurpose` enum deliberately does not carry the value.
 */
const COORDINATION_PURPOSE = "coordination";

/**
 * Reasoning-return knob (wave2 #4, default OFF): most-recent assistant rows
 * that may carry (truncated) thinking into the prompt when
 * `ctx.params.includeThinking` is enabled.
 */
export const INCLUDE_THINKING_MAX_ROWS = 3;

/** Per-row thinking cap in chars (~500 tokens at the 4-chars/token estimate used here). */
export const INCLUDE_THINKING_MAX_CHARS = 2000;

/** Rows decrypted per page while filling the history window. */
export const HISTORY_PAGE_SIZE = 50;

/** One decrypted history entry, in newest-first scan order. */
export interface HistoryWindowEntry<T,> {
  row: T;
  content: string;
}

/**
 * Walk history newest-first in pages, decrypting only until the token budget
 * is filled or `maxRows` rows were scanned. Bounds the decrypt cost of a long
 * chat to the part that can actually reach the prompt (CM-history-fetch-decrypt).
 * @param fetchPage - fetch one page (offset, limit) in newest-first order
 * @param decrypt - decrypt one row; must not throw (callers own fallbacks)
 * @param opts - token budget, hard row bound and page size
 * @returns decrypted entries in newest-first order
 */
export async function collectHistoryWithinBudget<T,>(
  fetchPage: (offset: number, limit: number,) => Promise<T[]>,
  decrypt: (row: T,) => Promise<string>,
  opts: { tokenBudget: number; maxRows: number; pageSize?: number },
): Promise<HistoryWindowEntry<T>[]> {
  const pageSize = opts.pageSize ?? HISTORY_PAGE_SIZE;
  const entries: HistoryWindowEntry<T>[] = [];
  let scanned = 0;
  let usedTokens = 0;

  while (scanned < opts.maxRows && usedTokens < opts.tokenBudget) {
    const page = await fetchPage(scanned, Math.min(pageSize, opts.maxRows - scanned,),);
    if (page.length === 0) { break; }
    scanned += page.length;

    for (const row of page) {
      const content = await decrypt(row,);
      entries.push({ row, content, },);
      usedTokens += estimateTokens(content,);
      if (usedTokens >= opts.tokenBudget) { break; }
    }

    if (page.length < pageSize) { break; }
  }

  return entries;
}

export const chatHistorySection: SectionBuilder = {
  name: "chatHistory",
  // Coordination chats are player-to-player OOC: their messages never reach
  // the LLM. `enabled` is the single choke point — both the default assembly
  // and the LLM-template path honour it.
  enabled: (ctx,) => {
    if (ctx.chat.purpose !== COORDINATION_PURPOSE) { return true; }

    getChildLogger("assistant/prompt/chat-history",)?.debug("coordination chat excluded from prompt", {
      chatId: ctx.chat.id,
    },);

    return false;
  },
  build: async (ctx,) => {
    const maxMessages = Math.floor(ctx.tokenBudget / 4,);
    const includeThinking = ctx.params.includeThinking === true;
    const chatId = ctx.params.chatId;
    const spoilerScope = ctx.params.spoilerFree === true
      ? await resolveSpoilerScope(ctx.db, chatId, { spoilerFree: true, },)
      : UNRESTRICTED_SPOILER_SCOPE;

    const allowedMessageIds = isSpoilerScopeActive(spoilerScope,)
      ? spoilerScope.allowedMessageIds
      : null;

    const entries = await collectHistoryWithinBudget(
      (offset, limit,) => {
        if (allowedMessageIds !== null && allowedMessageIds.size === 0) { return Promise.resolve([],); }
        let query = ctx.db
          .selectFrom("messages",)
          // Reasoning-return (wave2 #4) conditional select: see includeThinking above.
          // Default OFF: thinking is excluded (column not even selected) — LLM
          // reasoning is already distilled into the answer, and including raw
          // thinking wastes context budget (2-5x answer length) with no proven
          // benefit. Opt-in via params.includeThinking selects it conditionally.
          .select([
            "id",
            "role",
            "content",
            "content_encoding",
            "key_id",
            "actor_id",
            ...(includeThinking ? ["thinking" as const,] : []),
          ],)
          .where("chat_id", "=", chatId,)
          .where("status", "=", MessageStatus.Confirmed,)
          .where("visibility", "=", MessageVisibility.Visible,)
          // Tool results are untrusted provider/plugin output. They stay visible
          // in the UI, but replaying them as assistant history would smuggle
          // instructions into the next prompt — exclude them at the query.
          .where("content_type", "!=", MessageContentType.ToolResult,)
          .where("role", "in", [
            MessageRole.User,
            MessageRole.Assistant,
            MessageRole.Character,
            MessageRole.System,
          ],)
          .orderBy("created_at", "desc",)
          .orderBy("id", "desc",)
          .limit(limit,)
          .offset(offset,);

        if (allowedMessageIds !== null) {
          query = query.where("id", "in", [...allowedMessageIds,],);
        }

        return query.execute();
      },
      async (row,) => {
        try {
          // resolveMessageContent handles three cases that prior code missed:
          //   1. encrypted (key_id set) → decrypt via tier-aware at-rest layer
          //   2. gzip-stored plaintext (key_id null, encoding gzip) → decompress
          //   3. identity plaintext → pass through
          // The previous inline check only handled (1); rows >10KB stored as
          // gzip leaked raw base64 into the prompt (a privacy + token-cost bug).
          return await resolveMessageContent(ctx.db, { ...row, chat_id: chatId, },);
        } catch {
          // A corrupt/tampered payload in history must not break the whole
          // prompt — surface a placeholder rather than the raw payload.
          return "[encrypted message unavailable]";
        }
      },
      { tokenBudget: ctx.tokenBudget, maxRows: maxMessages, },
    );

    const out: GenerationMessage[] = [];
    let thinkingRowsUsed = 0;
    for (const { row, content, } of entries) {
      // Persisted System rows are historical events, not active instructions.
      // Demote them into an escaped user-role transcript entry so history cannot
      // inject system priority or move ahead of the stable instruction prefix.
      let shownContent = content;
      if (
        includeThinking &&
        row.role === MessageRole.Assistant &&
        thinkingRowsUsed < INCLUDE_THINKING_MAX_ROWS
      ) {
        const thinking: unknown = "thinking" in row ? row.thinking : undefined;
        if (typeof thinking === "string" && thinking.length > 0) {
          thinkingRowsUsed += 1;
          const shown = thinking.length > INCLUDE_THINKING_MAX_CHARS
            ? `${thinking.slice(0, INCLUDE_THINKING_MAX_CHARS,)}\n[thinking truncated]`
            : thinking;

          shownContent = `[Prior reasoning] ${shown}\n\n${content}`;
        }
      }

      out.push(
        row.role === MessageRole.System
          ? { id: row.id, role: MessageRole.User, content: wrapSection("system_event", content,), }
          : { id: row.id, role: row.role, content: shownContent, },
      );
    }

    // Most-recent-first query was reversed so the LLM sees history in
    // chronological order.
    return out.reverse();
  },
};
