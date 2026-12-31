// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI command surface for chat lifecycle: `/archive`, `/unarchive` and
 * `/export [format]` on the active chat. Stateless like `/chars`: each call
 * hits the server once and reports the outcome in the transcript, so no
 * client-side lifecycle cache can drift when the chat changes.
 */
import { writeFile, } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { safeFetch as _realFetch, } from "../../utils";
import { API_BASE, type CommandDescriptor, } from "./api";
import type { ChatHost, } from "./types";

/** Client-only lifecycle commands (completion/help strip registration). */
export const LIFECYCLE_COMMANDS: CommandDescriptor[] = [
  { name: "archive", descriptionKey: "commands.archive", },
  { name: "unarchive", descriptionKey: "commands.unarchive", },
  { name: "export", descriptionKey: "commands.export", },
];

/** Server-accepted export formats, in the order the route documents them. */
const EXPORT_FORMATS = ["markdown", "json", "jsonl", "html", "text",] as const;

/** One export format accepted by GET /chats/:id/export. */
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

const FORMAT_NAMES: readonly string[] = EXPORT_FORMATS;

/** @returns whether one string is a server-accepted export format. */
function isExportFormat(value: string,): value is ExportFormat {
  return FORMAT_NAMES.includes(value,);
}

/** Response of POST /chats/:id/archive and /unarchive. */
export interface ArchiveResult {
  ok: boolean;
  chatId: string;
}

/** Result of one lifecycle API call. */
export type LifecycleResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** One authenticated call; routes return either `{ data }` or a bare body. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; parseJson?: boolean } = {},
): Promise<LifecycleResult<T>> {
  try {
    const result = await _fetch<T>(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      handle401: false,
      ...(init.parseJson === false ? { parseJson: false, } : {}),
    },);

    if (!result.ok) {
      return { ok: false, error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message, };
    }

    let data: unknown = result.data;
    if (data !== null && typeof data === "object" && "data" in data) {
      // Server envelope `{ data: T }`: the key is proven above, only the
      // generic payload itself is unverified at this boundary.
      data = (data as { data: unknown }).data;
    }

    return { ok: true, data: data as T, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** Archive the active chat (owner/admin only; member callers get 403). */
export function archiveChat(
  chatId: string,
  sessionToken: string | undefined,
): Promise<LifecycleResult<ArchiveResult>> {
  return call<ArchiveResult>(`/api/v1/chats/${encodeURIComponent(chatId,)}/archive`, sessionToken, {
    method: "POST",
  },);
}

/** Unarchive the active chat (owner/admin only; member callers get 403). */
export function unarchiveChat(
  chatId: string,
  sessionToken: string | undefined,
): Promise<LifecycleResult<ArchiveResult>> {
  return call<ArchiveResult>(`/api/v1/chats/${encodeURIComponent(chatId,)}/unarchive`, sessionToken, {
    method: "POST",
  },);
}

/**
 * Fetch the chat export body for one format.
 * @param format - one of `markdown` (default), `json`, `jsonl`, `html`, `text`
 */
export function fetchChatExport(
  chatId: string,
  format: ExportFormat,
  sessionToken: string | undefined,
): Promise<LifecycleResult<string>> {
  return call<string>(
    `/api/v1/chats/${encodeURIComponent(chatId,)}/export?format=${encodeURIComponent(format,)}`,
    sessionToken,
    { parseJson: false, },
  );
}

/** @returns the export file extension for one accepted format. */
export function exportExtension(format: ExportFormat,): string {
  return format === "markdown" ? "md" : format === "text" ? "txt" : format;
}

/**
 * Write one export document to a file in `dir` (default: the OS temp dir),
 * named `loop-lore-chat-<chatId>-<timestamp>.<ext>` with characters outside
 * the filename-safe set collapsed to `_`.
 * @param content - export document body
 * @param chatId - active chat id, used only for the filename
 * @param format - accepted export format selecting the extension
 * @param dir - target directory; defaults to the OS temp dir
 * @returns the absolute path of the written file
 * @throws when the file cannot be written
 */
export async function saveChatExport(
  content: string,
  chatId: string,
  format: ExportFormat,
  dir: string = os.tmpdir(),
): Promise<string> {
  const safeId = chatId.replaceAll(/[^a-zA-Z0-9._-]/g, "_",);
  const file = path.join(dir, `loop-lore-chat-${safeId}-${Date.now()}.${exportExtension(format,)}`,);
  await writeFile(file, content, { encoding: "utf8", mode: 0o600, },);
  return file;
}

/** Print one system line in the transcript. */
function status(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/**
 * Dispatch chat lifecycle slash commands. Returns false for unowned commands.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 */
export async function dispatchLifecycleCommand(host: ChatHost, text: string,): Promise<boolean> {
  const [cmd, ...rest] = text.split(/\s+/,);
  const arg = rest.join(" ",).trim();
  const chatId = host.chatId;
  if (!chatId) { return false; }

  switch (cmd) {
    case "/archive": {
      const result = await archiveChat(chatId, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Archive failed: ${result.error}`,);
        return true;
      }

      status(
        host,
        "Chat archived. It is hidden from the normal chat list — restore it with /unarchive or the archived filter in the chat picker.",
      );

      return true;
    }

    case "/unarchive": {
      const result = await unarchiveChat(chatId, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Unarchive failed: ${result.error}`,);
        return true;
      }

      status(host, "Chat unarchived.",);
      return true;
    }

    case "/export": {
      const format = arg || "markdown";
      if (!isExportFormat(format,)) {
        host.showError(`Unknown format "${arg}". Usage: /export [${FORMAT_NAMES.join("|",)}]`,);
        return true;
      }

      const result = await fetchChatExport(chatId, format, host.sessionToken,);
      if (!result.ok) {
        host.showError(`Export failed: ${result.error}`,);
        return true;
      }

      let file: string;
      try {
        file = await saveChatExport(result.data, chatId, format,);
      } catch (error: unknown) {
        host.showError(`Export save failed: ${error instanceof Error ? error.message : String(error,)}`,);
        return true;
      }

      status(host, `Export saved: ${file} (${result.data.length} bytes)`,);
      return true;
    }

    default:
      return false;
  }
}
