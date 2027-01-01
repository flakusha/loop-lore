// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 300
/**
 * TUI command surface for chat sections: list, create and message assignment.
 * Stateless like `/pins`: numbered rows are re-listed after every mutation,
 * so no selection cache can drift when the chat changes.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import { API_BASE, type CommandDescriptor, loadMessages, } from "./api";
import type { ChatHost, ChatMessage, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const SECTION_COMMANDS: CommandDescriptor[] = [
  { name: "sections", descriptionKey: "commands.sections", },
];

/** Result of one sections API call. */
export type SectionResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** One authenticated JSON call; routes return either `{ data }` or a bare body. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; body?: unknown } = {},
): Promise<SectionResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: init.body,
      handle401: false,
    },);

    if (!result.ok) {
      return { ok: false, error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message, };
    }

    const data = result.data;
    return { ok: true, data: unwrap<T>(data,), };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** Unwrap one `{ data }` envelope; routes return either `{ data }` or a bare body. */
function unwrap<T,>(data: unknown,): T {
  if (data !== null && typeof data === "object" && !Array.isArray(data,) && "data" in data) {
    const envelope: { data: unknown } = data;
    return envelope.data as T;
  }

  return data as T;
}

/** One section row from GET /chats/:id/sections (server-served columns). */
export interface SectionRow {
  id: string;
  label: string;
  sort_index: number;
  description?: string | null;
  location_id?: string | null;
}

const ASSIGN_USAGE = "Usage: /sections assign <msgN> <sectionN>";
const SECTIONS_HINT = "/sections add <name> | /sections assign <msgN> <sectionN>";

/** How many recent transcript messages the `<msgN>` window covers. */
const RECENT_WINDOW = 20;

/** Read the chat's sections, ordered by the server. */
export function listSections(
  chatId: string,
  sessionToken: string | undefined,
): Promise<SectionResult<SectionRow[]>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}/sections`, sessionToken,);
}

/** Create a section appended to the end of the chat. */
export function createSection(
  chatId: string,
  label: string,
  sessionToken: string | undefined,
): Promise<SectionResult<{ id: string }>> {
  return call(`/api/v1/chats/${encodeURIComponent(chatId,)}/sections`, sessionToken, {
    method: "POST",
    body: { label, },
  },);
}

/** Assign (or clear) the section a transcript message belongs to. */
export function assignMessageSection(
  chatId: string,
  messageId: string,
  sectionId: string | null,
  sessionToken: string | undefined,
): Promise<SectionResult<{ ok: boolean; section_id: string | null }>> {
  return call(
    `/api/v1/chats/${encodeURIComponent(chatId,)}/messages/${encodeURIComponent(messageId,)}/section`,
    sessionToken,
    { method: "POST", body: { sectionId, }, },
  );
}

/** Print one system line in the transcript. */
function status(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/** Render results as numbered rows for stateless `<n>` selection. */
function numbered(rows: string[], hint: string,): string {
  return rows.length > 0 ? `${rows.map((row, index,) => `${index + 1}. ${row}`).join("\n",)}\n${hint}` : "(none)";
}

/**
 * The recent-message window `/sections assign <msgN>` selects from, oldest
 * first: the same transcript order the rows render in.
 * @returns the windowed messages
 */
export function recentMessages(host: ChatHost,): ChatMessage[] {
  return host.messages.slice(-RECENT_WINDOW,);
}

/** Fetch sections and print the numbered list (also after mutations). */
async function showSections(host: ChatHost, chatId: string,): Promise<void> {
  const result = await listSections(chatId, host.sessionToken,);
  if (!result.ok) {
    host.showError(`Sections failed: ${result.error}`,);
    return;
  }

  status(
    host,
    numbered(
      result.data.map((row,) => `${row.label} (#${row.sort_index}) [${row.id}]`),
      SECTIONS_HINT,
    ),
  );
}

/** Handle `/sections assign <msgN> <sectionN>`; always returns true. */
async function handleAssign(host: ChatHost, chatId: string, arg: string,): Promise<boolean> {
  const parts = arg.split(/\s+/,);
  const msgToken = parts[0] ?? "";
  const sectionToken = parts[1] ?? "";
  if (!/^\d+$/.test(msgToken,) || !/^\d+$/.test(sectionToken,) || parts.length !== 2) {
    host.showError(ASSIGN_USAGE,);
    return true;
  }

  const sections = await listSections(chatId, host.sessionToken,);
  if (!sections.ok) {
    host.showError(`Sections failed: ${sections.error}`,);
    return true;
  }

  const section = sections.data[parseIntOr(sectionToken, 0,) - 1];
  if (!section) {
    host.showError(`No section #${sectionToken}. Run /sections to list.`,);
    return true;
  }

  const message = recentMessages(host,)[parseIntOr(msgToken, 0,) - 1];
  if (!message) {
    host.showError(`No message #${msgToken} in the recent transcript (last ${RECENT_WINDOW}).`,);
    return true;
  }

  const result = await assignMessageSection(chatId, message.id, section.id, host.sessionToken,);
  if (!result.ok) {
    host.showError(`Assign failed: ${result.error}`,);
    return true;
  }

  status(host, `Message #${msgToken} assigned to section "${section.label}".`,);
  await loadMessages(host,);
  await showSections(host, chatId,);
  return true;
}

/**
 * Dispatch `/sections` slash commands. Returns false for unowned commands.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 */
export async function dispatchSectionCommand(host: ChatHost, text: string,): Promise<boolean> {
  const [cmd, sub, ...rest] = text.split(/\s+/,);
  if (cmd !== "/sections") { return false; }

  const chatId = host.chatId;
  if (chatId == null) {
    host.showError("No active chat. Create or select a chat first.",);
    return true;
  }

  const arg = rest.join(" ",).trim();
  switch (sub) {
    case undefined:
    case "":
    case "list": {
      await showSections(host, chatId,);
      return true;
    }

    case "add": {
      if (!arg) {
        host.showError("Usage: /sections add <name>",);
        return true;
      }

      const result = await createSection(chatId, arg, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Section create failed: ${result.error}`,);
        return true;
      }

      status(host, "Section created.",);
      await showSections(host, chatId,);
      return true;
    }

    case "assign":
      return handleAssign(host, chatId, arg,);

    default:
      host.showError(`Usage: /sections | ${SECTIONS_HINT}`,);
      return true;
  }
}
