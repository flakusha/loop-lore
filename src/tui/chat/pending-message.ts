// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * pending-message.ts — subcommand surface for a parked ask_user question.
 *
 * The bare `/pending` listing lives in `message-tools-commands.ts`; this
 * module adds the subcommand forms (`/pending answer <text>`, the `/pending
 * edit <text>` alias and `/pending remove`) and the one-shot hint the widget
 * prints when a chat with a parked question is opened. Transport reuses the
 * message-tools wrappers over the shared chat routes
 * (`GET/POST/DELETE /api/v1/chats/:id/pending-message`).
 */
import {
  answerPendingMessage,
  dismissPendingMessage,
  getPendingMessage,
} from "./message-tools-commands";
import type { ChatHost, } from "./types";

/** Server-enforced answer bound (AnswerBody, `src/routes/chats/pending-message.ts`). */
export const MAX_ANSWER_LENGTH = 4096;

/** One parsed `/pending …` invocation. */
export type PendingCommand =
  | { kind: "show" }
  | { kind: "answer"; answer: string }
  | { kind: "remove" }
  | { kind: "help" }
  | { kind: "unknown"; token: string };

/**
 * Parse a `/pending` input into its subcommand.
 * @param text - trimmed input starting with `/pending`
 * @returns the parsed action, or null when the text is not `/pending`
 */
export function parsePendingCommand(text: string,): PendingCommand | null {
  if (text !== "/pending" && !text.startsWith("/pending ",)) { return null; }

  const rest = text.slice("/pending".length,).trim();
  if (rest === "") { return { kind: "show", }; }

  const [verb, ...args] = rest.split(/\s+/,);
  if (verb === "help") { return { kind: "help", }; }
  if (verb === "remove") { return { kind: "remove", }; }
  if (verb === "answer" || verb === "edit") {
    return { kind: "answer", answer: args.join(" ",).trim(), };
  }

  return { kind: "unknown", token: verb ?? "", };
}

/** Print one system line in the transcript. */
function status(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

const PENDING_HELP = [
  "Pending question commands:",
  "  /pending — show the parked question",
  "  /pending answer <text> — answer it (resumes generation)",
  "  /pending edit <text> — alias of answer",
  "  /pending remove — dismiss the parked question",
].join("\n",);

/**
 * Handle the `/pending …` subcommand forms. The bare listing is left to the
 * message-tools dispatcher; this returns false for it.
 * @param host - chat widget host (chat id, token, transcript sinks)
 * @param text - trimmed input starting with `/`
 * @returns true when the text was a handled `/pending` subcommand
 */
export async function dispatchPendingCommand(host: ChatHost, text: string,): Promise<boolean> {
  const parsed = parsePendingCommand(text,);
  if (parsed === null || parsed.kind === "show") { return false; }

  const chatId = host.chatId;
  if (!chatId) {
    host.showError("No active chat. Create or select a chat first.",);
    return true;
  }

  if (parsed.kind === "help") {
    status(host, PENDING_HELP,);
    return true;
  }

  if (parsed.kind === "unknown") {
    host.showError(`Unknown /pending subcommand "${parsed.token}". ${PENDING_HELP}`,);
    return true;
  }

  if (parsed.kind === "remove") {
    const result = await dismissPendingMessage(chatId, host.sessionToken,);
    if (!result.ok) {
      host.showError(`Dismiss failed: ${result.error}`,);
      return true;
    }

    status(host, "Pending question dismissed.",);
    return true;
  }

  const answer = parsed.answer;
  if (!answer) {
    host.showError("Usage: /pending answer <text>",);
    return true;
  }

  if (answer.length > MAX_ANSWER_LENGTH) {
    host.showError(`Answer is too long (${answer.length} > ${MAX_ANSWER_LENGTH} characters).`,);
    return true;
  }

  const result = await answerPendingMessage(chatId, answer, host.sessionToken,);
  if (!result.ok) {
    host.showError(`Answer failed: ${result.error}`,);
    return true;
  }

  status(host, "Pending question answered.",);
  return true;
}

/**
 * Print a hint line when the just-opened chat carries a parked question.
 * One GET per chat open — cheap enough that no poll or SSE subscription is
 * needed for the hint; `/pending` re-fetches on demand.
 * @param host - chat widget host
 * @param chatId - the chat being opened
 */
export async function refreshPendingHint(host: ChatHost, chatId: string,): Promise<void> {
  const result = await getPendingMessage(chatId, host.sessionToken,);
  if (!result.ok) {
    // A chat must open cleanly offline: only an HTTP answer (4xx/5xx) is
    // worth an error line; a transport failure stays silent.

    if (result.status !== undefined) {
      host.showError(`Pending message check failed: ${result.error}`,);
    }

    return;
  }

  if (result.data.pending !== null) {
    status(
      host,
      `Pending question: ${result.data.pending.question}\n/pending answer <text> or /pending remove`,
    );
  }
}
