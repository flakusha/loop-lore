// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI command surface for message translations: `/translate <n> <locale>`
 * requests one translation via POST, `/translations <n>` (or
 * `/translate list <n>`) lists stored variants via GET. Stateless like
 * `/mem delete`: `<n>` is a 1-based row over the loaded transcript, so no
 * selection cache can drift when the chat changes.
 */
import { getSupportedLocales, isLocale, } from "../../i18n/locale-registry";
import { safeFetch as _realFetch, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import { API_BASE, type CommandDescriptor, } from "./api";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const TRANSLATE_COMMANDS: CommandDescriptor[] = [
  { name: "translate", descriptionKey: "commands.translateMessage", },
  { name: "translations", descriptionKey: "commands.listTranslations", },
];

/** Result of one translate API call. */
export type TranslateResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** One translation variant row from the list/POST routes. */
export interface TranslationRow {
  locale: string;
  content: string;
  provider: string | null;
  createdAt: string | null;
}

/** POST outcome when the provider skipped the translation. */
export interface TranslationSkipped {
  skipped: true;
  reason?: string;
  locale?: string;
}

/** One authenticated JSON call; routes return either `{ data }` or a bare body. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; body?: unknown } = {},
): Promise<TranslateResult<T>> {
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

    const data: unknown = result.data;
    const unwrapped = data !== null && typeof data === "object" && !Array.isArray(data,) && "data" in data
      ? data.data
      : data;

    return { ok: true, data: unwrapped as T, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** List stored translation variants for one message. */
export function listTranslations(
  messageId: string,
  sessionToken: string | undefined,
): Promise<TranslateResult<TranslationRow[]>> {
  return call(`/api/v1/messages/${encodeURIComponent(messageId,)}/translations`, sessionToken,);
}

/** Request (and read back) one translation of a message. */
export function translateMessage(
  messageId: string,
  locale: string,
  sessionToken: string | undefined,
): Promise<TranslateResult<TranslationRow | TranslationSkipped>> {
  return call(`/api/v1/messages/${encodeURIComponent(messageId,)}/translations`, sessionToken, {
    method: "POST",
    body: { locale, },
  },);
}

/** Print one system line in the transcript. */
function status(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/**
 * Resolve a 1-based `<n>` over the loaded transcript.
 * @returns the message id, or undefined after printing an error
 */
function resolveMessage(host: ChatHost, token: string,): string | undefined {
  const row = host.messages[parseIntOr(token, 0,) - 1];
  if (row === undefined) {
    host.showError(`No message #${token} in the loaded transcript.`,);
    return undefined;
  }

  return row.id;
}

/** Render variant rows for the transcript. */
function renderRows(rows: TranslationRow[],): string {
  return rows.length > 0
    ? rows.map((row,) => `[${row.locale}] ${row.content}${row.provider ? ` (${row.provider})` : ""}`).join("\n",)
    : "No stored translations for that message.";
}

/**
 * Dispatch translation slash commands. Returns false for unowned commands.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 */
export async function dispatchTranslateCommand(host: ChatHost, text: string,): Promise<boolean> {
  const [cmd, ...rest] = text.split(/\s+/,);
  if (cmd !== "/translate" && cmd !== "/translations") { return false; }

  if (host.chatId == null) {
    host.showError("No active chat. Create or select a chat first.",);
    return true;
  }

  const arg = rest.join(" ",).trim();
  if (cmd === "/translations") {
    if (!/^\d+$/.test(arg,)) {
      host.showError("Usage: /translations <n>",);
      return true;
    }

    const messageId = resolveMessage(host, arg,);
    if (messageId === undefined) { return true; }

    const result = await listTranslations(messageId, host.sessionToken,);
    if (!result.ok) {
      host.showError(`Translations failed: ${result.error}`,);
      return true;
    }

    status(host, renderRows(result.data,),);
    return true;
  }

  // `/translate list <n>` is an alias for `/translations <n>`.
  if (arg === "list" || arg.startsWith("list ",)) {
    return dispatchTranslateCommand(host, `/translations ${arg.slice(5,).trim()}`,);
  }

  const match = /^(\d+)\s+(\S+)$/.exec(arg,);
  if (!match) {
    host.showError("Usage: /translate <n> <locale> (or /translate list <n>)",);
    return true;
  }

  const locale = match[2]!.toLowerCase();
  if (!isLocale(locale,)) {
    host.showError(
      `Unsupported locale: ${match[2]!}. Supported: ${getSupportedLocales().join(", ",)}.`,
    );

    return true;
  }

  const messageId = resolveMessage(host, match[1]!,);
  if (messageId === undefined) { return true; }

  const result = await translateMessage(messageId, locale, host.sessionToken,);
  if (!result.ok) {
    host.showError(`Translate failed: ${result.error}`,);
    return true;
  }

  if (!("content" in result.data)) {
    status(host, `Translation skipped (${result.data.reason ?? "skipped"}).`,);
    return true;
  }

  status(host, `[${result.data.locale}] ${result.data.content}`,);
  return true;
}
