// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Table-to-card labelling transform.
 *
 * Adds `data-label="<column header>"` to every body `<td>` in rendered HTML
 * tables so narrow-screen CSS can render each row as a card with its header
 * text visible (`td[data-label]::before { content: attr(data-label) }`).
 *
 * Pure string -> string with no DOM/DOMParser dependency, so the same code
 * runs in the browser and under bun tests. DOMPurify strips non-allowlisted
 * attributes, so callers apply this transform AFTER sanitizing.
 *
 * @module frontend/alpine/chat-utils/table-cards
 */

import { escapeHtml, } from "../../../utils/html-escape";

interface Edit {
  pos: number;
  text: string;
}

interface Cell {
  isHeader: boolean;
  openStart: number;
  openEnd: number;
  contentStart: number;
  contentEnd: number;
}

/** Named character references decoded for cell labels. */
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  colon: ":",
  tab: "\t",
  newline: "\n",
};

const ENTITY_RE = /&(?:#(?:x([0-9a-f]+)|(\d+));?|([a-z][a-z0-9]*);)/gi;
const TABLE_OPEN_TAG_RE = /^<table(?=[\s/>])/i;
const TABLE_CLOSE_TAG_RE = /^<\/table\s*>/i;

/**
 * Decode HTML character references in a header cell's text so the label value
 * holds the real characters (`&amp;` -> `&`), not the escaped source spelling.
 * The result is re-escaped for the attribute by `escapeHtml`.
 */
function decodeEntities(text: string,): string {
  return text.replace(ENTITY_RE, (_match, ...groups: Array<string | undefined>) => {
    const [hex, dec, name,] = groups;
    if (hex !== undefined || dec !== undefined) {
      const code = hex === undefined ? Number(dec,) : Number(`0x${hex}`,);
      return Number.isInteger(code,) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code,) : _match;
    }

    const named = name === undefined ? undefined : NAMED_ENTITIES[name.toLowerCase()];
    return named ?? _match;
  },);
}

/** End index (just past `>`) of the tag starting at `pos`, quote-aware. */
function tagEnd(html: string, pos: number, limit: number,): number {
  let quote = "";
  for (let i = pos + 1; i < limit; i++) {
    const ch = html.charAt(i,);
    if (quote) {
      if (ch === quote) { quote = ""; }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i + 1;
    }
  }

  return limit;
}

/** Lower-cased tag name + closing flag of a raw tag (`</td>` -> `td`, true). */
function readTag(raw: string,): { name: string; closing: boolean } {
  const match = /^<\s*(\/?)\s*([a-z][a-z0-9-]*)/i.exec(raw,);
  if (!match) { return { name: "", closing: false, }; }
  return { name: (match[2] ?? "").toLowerCase(), closing: match[1] === "/", };
}

/**
 * Find the `</table>` matching an already-consumed `<table>` open tag,
 * counting nested tables so an inner table never closes the outer one.
 */
function findTableClose(
  html: string,
  from: number,
  limit: number,
): { start: number; end: number } | null {
  let depth = 1;
  let i = from;
  while (i < limit) {
    const lt = html.indexOf("<", i,);
    if (lt < 0 || lt >= limit) { return null; }
    const end = tagEnd(html, lt, limit,);
    const raw = html.slice(lt, end,);
    if (TABLE_OPEN_TAG_RE.test(raw,)) {
      depth += 1;
    } else if (TABLE_CLOSE_TAG_RE.test(raw,)) {
      depth -= 1;
      if (depth === 0) { return { start: lt, end, }; }
    }

    i = end;
  }

  return null;
}

/** Walk top-level HTML and collect edits for every outermost table block. */
function scanTables(html: string, from: number, to: number, edits: Edit[],): void {
  let i = from;
  while (i < to) {
    const lt = html.indexOf("<", i,);
    if (lt < 0 || lt >= to) { return; }
    const end = tagEnd(html, lt, to,);
    const raw = html.slice(lt, end,);
    if (!TABLE_OPEN_TAG_RE.test(raw,)) {
      i = lt + 1;
      continue;
    }

    const close = findTableClose(html, end, to,);
    if (!close) { return; } // Unclosed table: leave the markup untouched.
    collectTableEdits(html, end, close.start, edits,);
    i = close.end;
  }
}

/**
 * Parse one table's rows/cells and push `data-label` insertion edits for every
 * body `<td>`. Nested tables are recursed into and skipped at this level so
 * their rows never become outer body rows.
 */
function collectTableEdits(html: string, openEnd: number, bodyEnd: number, edits: Edit[],): void {
  const rows: Cell[][] = [];
  let row: Cell[] | null = null;
  let cell: Cell | null = null;

  const flushCell = (end: number,): void => {
    if (cell && row) {
      cell.contentEnd = end;
      row.push(cell,);
    }

    cell = null;
  };

  const flushRow = (end: number,): void => {
    flushCell(end,);
    if (row) { rows.push(row,); }
    row = null;
  };

  let i = openEnd;
  while (i < bodyEnd) {
    const lt = html.indexOf("<", i,);
    if (lt < 0 || lt >= bodyEnd) { break; }
    const end = tagEnd(html, lt, bodyEnd,);
    const raw = html.slice(lt, end,);
    const { name, closing, } = readTag(raw,);

    if (name === "table" && !closing) {
      const close = findTableClose(html, end, bodyEnd,);
      if (!close) { break; }
      collectTableEdits(html, end, close.start, edits,);
      i = close.end;
      continue;
    }

    if (name === "tr") {
      flushRow(lt,);
      if (!closing) { row = []; }
    } else if (name === "td" || name === "th") {
      if (closing) {
        flushCell(lt,);
      } else {
        if (!row) { row = []; }
        flushCell(lt,);
        cell = { isHeader: name === "th", openStart: lt, openEnd: end, contentStart: end, contentEnd: end, };
      }
    }

    i = end;
  }

  flushRow(bodyEnd,);

  const firstHeader = rows.findIndex((cells,) => cells.some((c,) => c.isHeader));
  const headerIndex = firstHeader >= 0 ? firstHeader : 0;
  const headerRow = rows[headerIndex];
  if (!headerRow) { return; }

  const labels = headerRow.map((c,) => {
    const inner = html.slice(c.contentStart, c.contentEnd,).replace(/<[^>]*>/g, "",);
    return decodeEntities(inner,).trim();
  },);

  for (let r = headerIndex + 1; r < rows.length; r++) {
    const cells = rows[r] ?? [];
    for (let c = 0; c < cells.length; c++) {
      const current = cells[c];
      const label = labels[c];
      // Extra cells beyond the header count, th cells, and cells that already
      // carry a label are left alone.
      if (!current || current.isHeader || label === undefined) { continue; }
      if (/\sdata-label\s*=/i.test(html.slice(current.openStart, current.openEnd,),)) { continue; }
      edits.push({ pos: current.openEnd - 1, text: ` data-label="${escapeHtml(label,)}"`, },);
    }
  }
}

/**
 * Add `data-label="<header>"` to each body `<td>` in every table of `html`.
 * Non-table input is returned byte-identical.
 *
 * @param html sanitized HTML string
 * @returns HTML with per-cell column labels
 */
export function addTableCardLabels(html: string,): string {
  if (!/<table/i.test(html,)) { return html; }
  const edits: Edit[] = [];
  scanTables(html, 0, html.length, edits,);
  if (edits.length === 0) { return html; }

  edits.sort((a, b,) => a.pos - b.pos);
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    out += html.slice(cursor, edit.pos,) + edit.text;
    cursor = edit.pos;
  }

  return out + html.slice(cursor,);
}
