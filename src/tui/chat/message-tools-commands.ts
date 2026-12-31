// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 500
/**
 * TUI command surface for message tools: reactions, polls, seen state, message
 * edit, chat pins and parked ask_user questions. Stateless like `/chars`:
 * numbered rows are re-listed on each call, so no selection cache can drift
 * when the chat changes.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import { API_BASE, type CommandDescriptor, loadMessages, } from "./api";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const MESSAGE_TOOLS_COMMANDS: CommandDescriptor[] = [
  { name: "react", descriptionKey: "commands.react", },
  { name: "clear-reactions", descriptionKey: "commands.clearReactions", },
  { name: "poll", descriptionKey: "commands.poll", },
  { name: "polls", descriptionKey: "commands.polls", },
  { name: "vote", descriptionKey: "commands.vote", },
  { name: "close-poll", descriptionKey: "commands.closePoll", },
  { name: "seen", descriptionKey: "commands.seen", },
  { name: "edit", descriptionKey: "commands.edit", },
  { name: "pins", descriptionKey: "commands.pins", },
  { name: "pin", descriptionKey: "commands.pin", },
  { name: "unpin", descriptionKey: "commands.unpin", },
  { name: "pending", descriptionKey: "commands.pending", },
  { name: "answer", descriptionKey: "commands.answer", },
  { name: "dismiss-pending", descriptionKey: "commands.dismissPending", },
];

/** Result of one message-tools API call. */
export type ToolsResult<T,> = { ok: true; data: T } | { ok: false; error: string; status?: number };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** One authenticated JSON call; routes return either `{ data }` or a bare body. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; body?: unknown; parseJson?: boolean } = {},
): Promise<ToolsResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: init.body,
      handle401: false,
      ...(init.parseJson === false ? { parseJson: false, } : {}),
    },);

    if (!result.ok) {
      // `status` is present only when the server answered (4xx/5xx); a
      // transport failure (fetch rejected) carries no status.
      return {
        ok: false,
        error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message,
        status: result.status,
      };
    }

    const data = result.data;
    return {
      ok: true,
      data: (data !== null && typeof data === "object" && !Array.isArray(data,)) && "data" in data
        ? (data as { data: T }).data
        : data as T,
    };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** One grouped reaction row from GET /messages/:id/reactions. */
export interface ReactionRow {
  emoji: string;
  count: number;
  userReacted: boolean;
}

/** One poll view shared by the poll endpoints. */
export interface PollView {
  id: string;
  messageId: string;
  question: string;
  options: string[];
  multi: boolean;
  closed: boolean;
  tallies: Array<{ optionIdx: number; count: number }>;
  viewerOptionIdxs: number[];
}

/** One pin row from GET /chats/:id/pins. */
export interface PinRow {
  id: string;
  message_id: string;
  content: string;
  display_name: string;
}

/** Parked ask_user state from GET /chats/:id/pending-message. */
export interface PendingMessageState {
  chatId: string;
  pending: { askId: string; question: string; createdAt: string } | null;
}

/** @returns the curated quick emoji list the server accepts. */
export function quickEmojis(sessionToken: string | undefined,): Promise<ToolsResult<string[]>> {
  return call("/api/v1/messages/quick-emojis", sessionToken,);
}

/** Read grouped reactions for one message. */
export function listReactions(
  messageId: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<ReactionRow[]>> {
  return call(`/api/v1/messages/${encodeURIComponent(messageId,)}/reactions`, sessionToken,);
}

/** Toggle one reaction on a message. */
export function toggleReaction(
  messageId: string,
  emoji: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<{ toggled: boolean; emoji: string }>> {
  return call(`/api/v1/messages/${encodeURIComponent(messageId,)}/reactions`, sessionToken, {
    method: "POST",
    body: { emoji, },
  },);
}

/** Remove the caller's reactions on a message. */
export function clearReactions(
  messageId: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<{ ok: boolean }>> {
  return call(`/api/v1/messages/${encodeURIComponent(messageId,)}/reactions`, sessionToken, {
    method: "DELETE",
  },);
}

/** Read one message's poll. */
export function getPoll(
  messageId: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<PollView>> {
  return call(`/api/v1/messages/${encodeURIComponent(messageId,)}/poll`, sessionToken,);
}

/** Create a poll on one message (2-10 options). */
export function createPoll(
  messageId: string,
  question: string,
  options: string[],
  sessionToken: string | undefined,
): Promise<ToolsResult<PollView>> {
  return call(`/api/v1/messages/${encodeURIComponent(messageId,)}/poll`, sessionToken, {
    method: "POST",
    body: { question, options, multi: false, },
  },);
}

/** Cast or replace a vote on one poll option index. */
export function votePoll(
  messageId: string,
  optionIdx: number,
  sessionToken: string | undefined,
): Promise<ToolsResult<PollView>> {
  return call(`/api/v1/messages/${encodeURIComponent(messageId,)}/poll/vote`, sessionToken, {
    method: "POST",
    body: { optionIdx, },
  },);
}

/** Close one message's poll. */
export function closePoll(
  messageId: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<PollView>> {
  return call(`/api/v1/messages/${encodeURIComponent(messageId,)}/poll/close`, sessionToken, {
    method: "POST",
  },);
}

/** List all polls in a chat. */
export function listChatPolls(
  chatId: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<PollView[]>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}/polls`, sessionToken,);
}

/** Read grouped seen-state viewers for one message. */
export function getSeen(
  messageId: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<Array<{ actorId: string; state: string; seenAt: string | null; count: number }>>> {
  return call(`/api/v1/messages/${encodeURIComponent(messageId,)}/seen`, sessionToken,);
}

/** Mark one message seen (or processing/unseen). */
export function markSeen(
  messageId: string,
  state: "seen" | "processing" | "unseen",
  sessionToken: string | undefined,
): Promise<ToolsResult<{ ok: boolean; reset?: boolean }>> {
  return call(`/api/v1/messages/${encodeURIComponent(messageId,)}/seen`, sessionToken, {
    method: "POST",
    body: { state, },
  },);
}

/** Edit the content of a user message. */
export function editMessage(
  messageId: string,
  content: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<{ id: string; content: string; edited_at: boolean }>> {
  return call(`/api/v1/messages/${encodeURIComponent(messageId,)}`, sessionToken, {
    method: "PATCH",
    body: { content, },
  },);
}

/** List pinned messages in a chat. */
export function listPins(
  chatId: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<PinRow[]>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}/pins`, sessionToken,);
}

/** Pin a message in a chat. */
export function pinMessage(
  chatId: string,
  messageId: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<{ ok: boolean; id: string; already?: boolean }>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}/pins`, sessionToken, {
    method: "POST",
    body: { messageId, },
  },);
}

/** Unpin a pin by id. */
export function unpinMessage(
  chatId: string,
  pinId: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<{ ok: boolean }>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}/pins/${encodeURIComponent(pinId,)}`, sessionToken, {
    method: "DELETE",
  },);
}

/** Read the parked ask_user question for a chat. */
export function getPendingMessage(
  chatId: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<PendingMessageState>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}/pending-message`, sessionToken,);
}

/** Answer a parked ask_user question (resumes generation). */
export function answerPendingMessage(
  chatId: string,
  answer: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<unknown>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}/pending-message/answer`, sessionToken, {
    method: "POST",
    body: { answer, },
  },);
}

/** Dismiss a parked ask_user question. */
export function dismissPendingMessage(
  chatId: string,
  sessionToken: string | undefined,
): Promise<ToolsResult<PendingMessageState>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}/pending-message`, sessionToken, {
    method: "DELETE",
  },);
}

/** Print one system line in the transcript. */
function status(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/** @returns the id of the last message in the loaded transcript. */
function lastMessageId(host: ChatHost,): string | undefined {
  return host.messages[host.messages.length - 1]?.id;
}

/**
 * @returns the selected transcript message id, or the last message when there
 * is no selection (preserving legacy last-message behavior).
 */
export function targetMessageId(host: ChatHost,): string | undefined {
  return host.selectedMessageId ?? lastMessageId(host,);
}

/** @returns the id of the last user-authored message in the transcript. */
function lastUserId(host: ChatHost,): string | undefined {
  for (let i = host.messages.length - 1; i >= 0; i--) {
    if (host.messages[i]!.role === "user") { return host.messages[i]!.id; }
  }

  return undefined;
}

/** @returns the selected message when it is user-authored, else the last user message. */
export function targetUserId(host: ChatHost,): string | undefined {
  const selected = host.messages.find((message,) => message.id === host.selectedMessageId);
  return selected?.role === "user" ? selected.id : lastUserId(host,);
}

/** Render results as numbered rows for stateless `<n>` selection. */
function numbered(rows: string[], hint: string,): string {
  return rows.length > 0 ? `${rows.map((row, index,) => `${index + 1}. ${row}`).join("\n",)}\n${hint}` : "(none)";
}

/**
 * Dispatch message-tools slash commands. Returns false for unowned commands.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 */
export async function dispatchMessageToolsCommand(host: ChatHost, text: string,): Promise<boolean> {
  const [cmd, ...rest] = text.split(/\s+/,);
  const arg = rest.join(" ",).trim();
  const chatId = host.chatId;
  if (!chatId) { return false; }

  switch (cmd) {
    case "/react": {
      const emojis = await quickEmojis(host.sessionToken,);
      if (!emojis.ok) {
        host.showError(`Reactions failed: ${emojis.error}`,);
        return true;
      }

      const messageId = targetMessageId(host,);
      if (!messageId) {
        host.showError("No message in the transcript.",);
        return true;
      }

      let emoji = arg;
      if (/^\d+$/.test(arg,)) { emoji = emojis.data[parseIntOr(arg, 0,) - 1] ?? ""; }
      if (!emoji) {
        status(host, numbered(emojis.data, "/react <n|emoji>",),);
        return true;
      }

      const result = await toggleReaction(messageId, emoji, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Reaction failed: ${result.error}`,);
        return true;
      }

      status(host, `${result.data.toggled ? "Added" : "Removed"} reaction ${emoji}`,);
      await loadMessages(host,);
      return true;
    }

    case "/clear-reactions": {
      const messageId = targetMessageId(host,);
      if (!messageId) {
        host.showError("No message in the transcript.",);
        return true;
      }

      const result = await clearReactions(messageId, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Clear reactions failed: ${result.error}`,);
        return true;
      }

      status(host, "Reactions cleared.",);
      await loadMessages(host,);
      return true;
    }

    case "/poll": {
      const messageId = targetMessageId(host,);
      if (!messageId) {
        host.showError("No message in the transcript.",);
        return true;
      }

      const parts = arg.split("|",).map((part,) => part.trim()).filter(Boolean,);
      if (!arg) {
        host.showError("Usage: /poll <question> | <option 1> | <option 2>",);
        return true;
      }

      const result = await createPoll(messageId, parts[0] ?? "", parts.slice(1,), host.sessionToken,);
      if (!result.ok) {
        host.showError(`Poll failed: ${result.error}`,);
        return true;
      }

      status(host, `Poll created: ${result.data.question}`,);
      await loadMessages(host,);
      return true;
    }

    case "/polls": {
      const result = await listChatPolls(chatId, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Polls failed: ${result.error}`,);
        return true;
      }

      status(
        host,
        result.data.length > 0
          ? result.data.map((poll,) => `${poll.closed ? "[closed]" : "[open]"} ${poll.question} (${poll.messageId})`)
            .join("\n",)
          : "No polls in this chat.",
      );

      return true;
    }

    case "/vote": {
      const messageId = targetMessageId(host,);
      if (!messageId) {
        host.showError("No message in the transcript.",);
        return true;
      }

      const poll = await getPoll(messageId, host.sessionToken,);
      if (!poll.ok) {
        host.showError(`Poll failed: ${poll.error}`,);
        return true;
      }

      if (!arg) {
        status(host, numbered(poll.data.options, "/vote <n>",),);
        return true;
      }

      const optionIdx = parseIntOr(arg, 0,) - 1;
      if (optionIdx < 0 || optionIdx >= poll.data.options.length) {
        host.showError(`No poll option #${arg}. Run /vote to list.`,);
        return true;
      }

      const result = await votePoll(messageId, optionIdx, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Vote failed: ${result.error}`,);
        return true;
      }

      status(host, `Voted: ${poll.data.options[optionIdx]}`,);
      return true;
    }

    case "/close-poll": {
      const messageId = targetMessageId(host,);
      if (!messageId) {
        host.showError("No message in the transcript.",);
        return true;
      }

      const result = await closePoll(messageId, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Close poll failed: ${result.error}`,);
        return true;
      }

      status(host, "Poll closed.",);
      return true;
    }

    case "/seen": {
      const messageId = targetMessageId(host,);
      if (!messageId) {
        host.showError("No message in the transcript.",);
        return true;
      }

      if (arg === "list") {
        const result = await getSeen(messageId, host.sessionToken,);
        if (!result.ok) {
          host.showError(`Seen failed: ${result.error}`,);
          return true;
        }

        status(
          host,
          result.data.length > 0
            ? result.data.map((v,) => `${v.actorId}: ${v.state}`).join("\n",)
            : "No seen-state records.",
        );

        return true;
      }

      const state = arg === "processing" || arg === "unseen" ? arg : "seen";
      const result = await markSeen(messageId, state, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Seen failed: ${result.error}`,);
        return true;
      }

      status(host, `Seen state: ${state}`,);
      return true;
    }

    case "/edit": {
      const messageId = targetUserId(host,);
      if (!messageId) {
        host.showError("No user message to edit.",);
        return true;
      }

      if (!arg) {
        host.showError("Usage: /edit <new content>",);
        return true;
      }

      const result = await editMessage(messageId, arg, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Edit failed: ${result.error}`,);
        return true;
      }

      status(host, "Message edited.",);
      await loadMessages(host,);
      return true;
    }

    case "/pins": {
      const result = await listPins(chatId, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Pins failed: ${result.error}`,);
        return true;
      }

      status(host, numbered(result.data.map((p,) => `${p.content.slice(0, 80,)} [${p.id}]`), "/unpin <n>",),);
      return true;
    }

    case "/pin": {
      const messageId = targetMessageId(host,);
      if (!messageId) {
        host.showError("No message in the transcript.",);
        return true;
      }

      const result = await pinMessage(chatId, messageId, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Pin failed: ${result.error}`,);
        return true;
      }

      status(host, result.data.already ? "Already pinned." : "Message pinned.",);
      return true;
    }

    case "/unpin": {
      const pins = await listPins(chatId, host.sessionToken,);
      if (!pins.ok) {
        host.showError(`Pins failed: ${pins.error}`,);
        return true;
      }

      const pin = pins.data[parseIntOr(arg, 0,) - 1];
      if (!pin) {
        host.showError("No pin at that number. Run /pins to list.",);
        return true;
      }

      const result = await unpinMessage(chatId, pin.id, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Unpin failed: ${result.error}`,);
        return true;
      }

      status(host, "Message unpinned.",);
      return true;
    }

    case "/pending": {
      const result = await getPendingMessage(chatId, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Pending message failed: ${result.error}`,);
        return true;
      }

      status(
        host,
        result.data.pending
          ? `Pending question: ${result.data.pending.question}\n/answer <text> or /dismiss-pending`
          : "No pending question.",
      );

      return true;
    }

    case "/answer": {
      if (!arg) {
        host.showError("Usage: /answer <text>",);
        return true;
      }

      const result = await answerPendingMessage(chatId, arg, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Answer failed: ${result.error}`,);
        return true;
      }

      status(host, "Pending question answered.",);
      return true;
    }

    case "/dismiss-pending": {
      const result = await dismissPendingMessage(chatId, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Dismiss failed: ${result.error}`,);
        return true;
      }

      status(host, "Pending question dismissed.",);
      return true;
    }

    default:
      return false;
  }
}
