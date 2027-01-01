// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared rendering/parsing helpers for the chat-settings TUI commands,
 * moved verbatim out of `chat-settings-commands.ts` so the dispatcher
 * groups stay under the size budget. Both the original dispatcher and the
 * extracted verb/security modules import these; `parseIsoInstant` is
 * re-exported from `chat-settings-commands.ts` for its existing callers.
 */
import { toDate, } from "../../utils/date";
import type { SettingsRow, } from "./chat-settings-transport";
import type { ChatHost, } from "./types";

export type AnyResult<T,> = { ok: true; data: T } | { ok: false; error: string; status?: number };

/** Render one command result as a system row (or an error line). */
export function report<T,>(host: ChatHost, result: AnyResult<T>, format: (data: T,) => string,): void {
  if (!result.ok) {
    host.showError(result.error,);
    return;
  }

  host.addMessage({ id: crypto.randomUUID(), role: "system", content: format(result.data,), },);
}

/**
 * Parse a client-supplied ISO instant.
 * @param text - raw token
 * @returns canonical ISO string, or null when unparseable
 */
export function parseIsoInstant(text: string,): string | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(text,)) { return null; }

  const date = toDate(text,);

  return Number.isNaN(date.getTime(),) ? null : date.toISOString();
}

/** Last token is the literal `confirm` gate for destructive verbs. */
export function confirmed(parts: string[],): boolean {
  return parts[parts.length - 1] === "confirm";
}

/** Stringify one row field for display. */
export function field(row: SettingsRow, key: string,): string {
  const value = row[key];
  return value === undefined || value === null ? "" : String(value,);
}

/** Numbered rows over loosely-shaped list rows (the `/switch <n>` vocabulary). */
export function numberedRows(rows: SettingsRow[], label: (row: SettingsRow,) => string,): string {
  if (rows.length === 0) { return "(none)"; }
  return rows.map((row, index,) => `${index + 1}. ${label(row,)}`).join("\n",);
}

/** Resolve `<n|id>` against a fetched list (numbers are 1-based row handles). */
export function resolveRow<T extends SettingsRow,>(rows: T[], token: string, idKey: string,): T | undefined {
  if (/^\d+$/.test(token,)) { return rows[Number(token,) - 1]; }
  return rows.find((row,) => field(row, idKey,) === token || field(row, "id",) === token);
}

/** Flat `key: value` lines for object payloads (context / prompt previews). */
export function summaryLines(payload: SettingsRow,): string {
  const lines = Object.entries(payload,)
    .filter(([, value,],) => value !== undefined && value !== null && typeof value !== "object")
    .map(([key, value,],) => `${key}: ${String(value,)}`);

  return lines.length > 0 ? lines.join("\n",) : "(no data)";
}
