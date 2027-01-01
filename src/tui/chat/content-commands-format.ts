// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Rendering helpers for the TUI content slash commands, split out of
 * `content-commands.ts` so the dispatch module and the formatters stay
 * under the size budget.
 */
import { type ContentResult, type ContentRow, } from "../content-api";
import type { ChatHost, } from "./types";

/** @param host - chat widget host */
export function system(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/** Render one result as a system row (or an error line). */
export function report<T,>(host: ChatHost, result: ContentResult<T>, format: (data: T,) => string,): void {
  if (!result.ok) {
    host.showError(result.error,);
    return;
  }

  system(host, format(result.data,),);
}

/**
 * Unavailable states (501/503/422/404 feature-gated) render inline as a
 * system row, never as an error. Returns true when it handled the result.
 * @param host - chat widget host
 * @param result - failed result
 * @param label - surface label for the inline line
 */
export function reportUnavailable<T,>(host: ChatHost, result: ContentResult<T>, label: string,): boolean {
  if (result.ok) { return false; }
  if (result.status === 501 || result.status === 503 || result.status === 422 || result.status === 404) {
    system(host, `${label} unavailable: ${result.error}`,);
    return true;
  }

  return false;
}

/** @param row - server row */
export function field(row: ContentRow, ...keys: string[]): string {
  for (const key of keys) {
    const value: unknown = row[key];
    if (typeof value === "string" && value) { return value; }
    if (typeof value === "number") { return String(value,); }
  }

  return "";
}

/** @param rows - server rows */
export function numberedRows(rows: ContentRow[], empty: string, format: (row: ContentRow,) => string,): string {
  if (rows.length === 0) { return empty; }
  return rows.map((row, index,) => `${index + 1}. ${format(row,)}`).join("\n",);
}

/** @param args - tokens after the verb */
export function hasConfirm(args: string[],): boolean {
  return args[args.length - 1] === "confirm";
}

/** @param rows - RAG document rows */
export function ragDocRows(rows: ContentRow[],): string {
  return numberedRows(
    rows,
    "No RAG documents.",
    (row,) => `${field(row, "title", "sourceKey", "id",)} ${field(row, "status",)}`,
  );
}

/** Defensive top-level rendering of the `t.Any` analytics payload. @param data - overview payload */
export function analyticsRows(data: unknown,): string {
  if (data === null || typeof data !== "object") { return "Analytics: no data."; }
  const lines: string[] = [];
  for (const [key, value,] of Object.entries(data,)) {
    if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
      lines.push(`${key}: ${value}`,);
    } else if (Array.isArray(value,)) {
      lines.push(`${key}: ${value.length} rows`,);
    }
  }

  return lines.length > 0 ? `Analytics:\n${lines.join("\n",)}` : "Analytics: no data.";
}
