// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared render/report helpers for the RPG-world TUI commands, moved
 * verbatim out of `rpg-world-commands.ts` so the dispatcher groups stay
 * under the size budget. Both the original dispatcher and the extracted
 * gm-notes module import these.
 */
import type { RpgWorldResult, RpgWorldRow, } from "../rpg-world-api";
import type { ChatHost, } from "./types";

/** @param host - chat widget host */
export function system(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/** Render one result as a system row (or an error line). */
export function report<T,>(host: ChatHost, result: RpgWorldResult<T>, format: (data: T,) => string,): void {
  if (!result.ok) {
    host.showError(result.error,);
    return;
  }

  system(host, format(result.data,),);
}

/** @param row - server row */
export function field(row: RpgWorldRow, ...keys: string[]): string {
  for (const key of keys) {
    const value: unknown = row[key];
    if (typeof value === "string" && value) { return value; }
    if (typeof value === "number") { return String(value,); }
  }

  return "";
}

/** @param rows - server rows */
export function numberedRows(rows: RpgWorldRow[], empty: string, format: (row: RpgWorldRow,) => string,): string {
  if (rows.length === 0) { return empty; }
  return rows.map((row, index,) => `${index + 1}. ${format(row,)}`).join("\n",);
}

/** @param args - tokens after the verb */
export function hasConfirm(args: string[],): boolean {
  return args[args.length - 1] === "confirm";
}
