// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { escapeMarkup, } from "../markup";
import { formatMarkdown, } from "./markdown";

/**
 * Replace (or remove) the single live-generation row in a transcript.
 * @param row - current row index, or null when no stream row exists
 * @param lines - transcript rows, mutated in place
 * @param content - latest snapshot, or null to remove the row
 * @param markdown - render the snapshot as markdown (server-accepted
 *   `?format=md` stream) instead of HTML-stripped plain text
 * @returns the row index to keep for the next update, or null
 */
export function applyStreamRow(
  row: number | null,
  lines: string[],
  content: string | null,
  markdown = false,
): number | null {
  if (content === null) {
    if (row === null) { return null; }
    lines.splice(row, 1,);
    return null;
  }

  // formatMarkdown output is markup-safe (tags and HTML escaped), so the
  // cyan wrapper keeps the live row visually distinct in both modes.
  const body = markdown ? formatMarkdown(content,) : escapeMarkup(content,);
  const line = `{cyan-fg}${body}{/cyan-fg}`;
  if (row === null) {
    lines.push(line,);
    return lines.length - 1;
  }

  lines[row] = line;
  return row;
}

/**
 * Replace (or remove) the single dim thinking row in a transcript. Kept
 * separate from {@link applyStreamRow} so a thinking snapshot can never
 * replace the assistant row. `null`/empty removes the row.
 * @param row - current row index, or null when no thinking row exists
 * @param lines - transcript rows, mutated in place
 * @param content - latest thinking snapshot, or null to remove the row
 * @returns the row index to keep for the next update, or null
 */
export function applyThinkingRow(
  row: number | null,
  lines: string[],
  content: string | null,
): number | null {
  if (content === null || content === "") {
    if (row === null) { return null; }
    lines.splice(row, 1,);
    return null;
  }

  const line = `{gray}✻ thinking: ${escapeMarkup(content,)}{/gray}`;
  if (row === null) {
    lines.push(line,);
    return lines.length - 1;
  }

  lines[row] = line;
  return row;
}

/** Widget surface the live thinking row needs (see `ChatWidget`). */
export interface ThinkingRowHost {
  transcriptLines: string[];
  sourceMessageIds: (string | null)[];
  thinkingRow: number | null;
  streamRow: number | null;
  scrollToBottom(): void;
}

/**
 * Apply one thinking snapshot to the host transcript: replace the thinking
 * row in place, keep `sourceMessageIds` in step, and shift the assistant
 * stream row when the thinking row above it goes away.
 * @param host - widget transcript surface
 * @param content - latest thinking snapshot, or null to clear the row
 */
export function setThinkingRow(host: ThinkingRowHost, content: string | null,): void {
  const previous = host.thinkingRow;
  host.thinkingRow = applyThinkingRow(previous, host.transcriptLines, content,);
  if (content === null && previous !== null) {
    host.sourceMessageIds.splice(previous, 1,);
    if (host.streamRow !== null && host.streamRow > previous) { host.streamRow -= 1; }
  } else if (content !== null && previous === null) { host.sourceMessageIds.push(null,); }

  host.scrollToBottom();
}
