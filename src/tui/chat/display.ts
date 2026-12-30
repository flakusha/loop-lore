// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { escapeMarkup, } from "../markup";
import { visibleWidth, } from "../pi";
import { formatMarkdown, } from "./markdown";
import type { ChatMessage, } from "./types";

/**
 * Compact attachment chip: `[count:firstAssetId…]`. The asset id comes from
 * the API payload, so it is escaped before reaching the tagged row.
 */
function attachmentChip(
  attachments: NonNullable<ChatMessage["attachments"]>,
): string {
  const count = attachments.length;
  const first = attachments[0]?.assetId ?? "";
  const id = Array.from(first,).slice(0, 8,).join("",);
  const raw = count + (id ? ":" + id : "");
  return " {bold}[" + escapeMarkup(raw,) + "]{/bold}";
}

/**
 * Format a full message line as blessed markup. Wrapping to the terminal
 * width happens at render time so a resize reflows the whole transcript.
 * @param message - chat message
 * @returns blessed markup string with an optional attachment chip.
 */
export function formatMessageLine(message: ChatMessage,): string {
  const prefix = message.actorName
    ? `{bold}${escapeMarkup(message.actorName,)}{/bold}: `
    : `{bold}${escapeMarkup(message.role,)}{/bold}: `;

  const chip = message.attachments?.length
    ? attachmentChip(message.attachments,)
    : "";

  return prefix + formatMarkdown(message.content,) + chip;
}

interface StyleTag {
  name: string;
  raw: string;
}

interface Glyph {
  raw: string;
  width: number;
  isSpace: boolean;
  style: readonly StyleTag[];
}

/**
 * Split one tagged line into styled glyphs, preserving hard newlines as
 * separate paragraphs and carrying active styles across them.
 */
function parseTaggedLine(line: string,): Glyph[][] {
  const paragraphs: Glyph[][] = [[],];
  const open: StyleTag[] = [];

  const pushGlyph = (raw: string, visible: string, isSpace: boolean,): void => {
    paragraphs.at(-1,)!.push({
      raw,
      width: visibleWidth(visible,),
      isSpace,
      style: [...open,],
    },);
  };

  const pushText = (text: string,): void => {
    for (const ch of text.replaceAll("\t", "    ",)) {
      if (ch === "\n") {
        paragraphs.push([],);
        continue;
      }

      if (ch === "\r") { continue; }
      pushGlyph(ch, ch, ch === " ",);
    }
  };

  const tag = /\{(\/?)([a-z0-9-]+)\}/gi;
  let last = 0;
  let match = tag.exec(line,);
  while (match !== null) {
    pushText(line.slice(last, match.index,),);
    const slash = match[1] === "/";
    const name = match[2]!.toLowerCase();
    const raw = match[0];
    if (name === "open" || name === "close") {
      if (slash) {
        pushGlyph(raw, raw, false,);
      } else {
        pushGlyph(raw, name === "open" ? "{" : "}", false,);
      }
    } else if (slash) {
      for (let i = open.length - 1; i >= 0; i--) {
        if (open[i]!.name === name) {
          open.splice(i, 1,);
          break;
        }
      }
    } else {
      open.push({ name, raw, },);
    }

    last = tag.lastIndex;
    match = tag.exec(line,);
  }

  pushText(line.slice(last,),);
  return paragraphs;
}

function trimTrailingSpaces(row: Glyph[],): Glyph[] {
  let end = row.length;
  while (end > 0 && row[end - 1]!.isSpace) { end--; }
  return row.slice(0, end,);
}

function rowWidthOf(row: readonly Glyph[],): number {
  let total = 0;
  for (const glyph of row) { total += glyph.width; }
  return total;
}

/** Greedy word wrap in display columns; a long word hard-breaks between glyphs. */
function wrapParagraph(glyphs: readonly Glyph[], width: number,): Glyph[][] {
  const rows: Glyph[][] = [];
  let row: Glyph[] = [];
  let rowWidth = 0;
  let breakIndex = -1;

  const flush = (): void => {
    rows.push(trimTrailingSpaces(row,),);
    row = [];
    rowWidth = 0;
    breakIndex = -1;
  };

  for (const glyph of glyphs) {
    if (glyph.isSpace) {
      if (row.length === 0) {
        if (glyph.width <= width) {
          row.push(glyph,);
          rowWidth += glyph.width;
          breakIndex = row.length;
        }
      } else if (rowWidth + glyph.width <= width) {
        row.push(glyph,);
        rowWidth += glyph.width;
        breakIndex = row.length;
      } else {
        flush();
      }

      continue;
    }

    if (rowWidth + glyph.width <= width) {
      row.push(glyph,);
      rowWidth += glyph.width;
      continue;
    }

    if (row.length > 0 && breakIndex > 0) {
      const completed = trimTrailingSpaces(row.slice(0, breakIndex,),);
      const carry = row.slice(breakIndex,);
      if (completed.length > 0) { rows.push(completed,); }
      row = carry;
      rowWidth = rowWidthOf(carry,);
      breakIndex = -1;
    }

    if (rowWidth + glyph.width > width && row.length > 0) {
      rows.push(trimTrailingSpaces(row,),);
      row = [];
      rowWidth = 0;
      breakIndex = -1;
    }

    row.push(glyph,);
    rowWidth += glyph.width;
  }

  if (row.length > 0) { rows.push(trimTrailingSpaces(row,),); }
  if (glyphs.length === 0) { rows.push([],); }
  return rows;
}

/** Re-emit style tags per row so wrapped rows stay self-contained. */
function renderGlyphRow(glyphs: readonly Glyph[],): string {
  let out = "";
  let open: readonly StyleTag[] = [];
  for (const glyph of glyphs) {
    const target = glyph.style;
    let common = 0;
    while (
      common < open.length && common < target.length &&
      open[common]!.name === target[common]!.name && open[common]!.raw === target[common]!.raw
    ) {
      common++;
    }

    for (let i = open.length - 1; i >= common; i--) { out += `{/${open[i]!.name}}`; }
    for (let i = common; i < target.length; i++) { out += target[i]!.raw; }
    open = target;
    out += glyph.raw;
  }

  for (let i = open.length - 1; i >= 0; i--) { out += `{/${open[i]!.name}}`; }
  return out;
}

/**
 * Split embedded newlines into rows and word-wrap tagged transcript rows to
 * `width` display columns. Returns tagged markup; call `tagsToAnsi` at render.
 * @param lines - tagged transcript rows
 * @param width - available content columns (terminal width minus scrollbar)
 * @returns wrapped tagged rows
 */
export function wrapTaggedLines(lines: readonly string[], width: number,): string[] {
  const limit = Math.max(1, Math.trunc(width,),);
  const wrapped: string[] = [];
  for (const line of lines) {
    for (const glyphs of parseTaggedLine(line,)) {
      for (const row of wrapParagraph(glyphs, limit,)) {
        wrapped.push(renderGlyphRow(row,),);
      }
    }
  }

  return wrapped;
}
