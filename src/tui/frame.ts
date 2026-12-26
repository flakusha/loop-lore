// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Box-drawing frame helpers — the pi-tui replacement for `blessed.box`
 * `border: { type: "line" }` + `label`.
 */

import { tagsToAnsi, themeFgAnsi, } from "./ansi";
import { glyph, } from "./glyphs";
import { padding, type ThemeColor, truncateToWidth, visibleWidth, } from "./pi";

/** ANSI colors used by the frames (the old blessed border fg values). */
export type FrameColor = "cyan" | "yellow" | "magenta";

/** Frame color names → semantic pi-tui theme tokens. */
const FRAME_TOKENS: Record<FrameColor, ThemeColor> = {
  cyan: "borderAccent",
  yellow: "warning",
  magenta: "accent",
};

/**
 * Render `content` inside a titled single-line border.
 *
 * Content rows are truncated/padded to the inner width; short content is
 * padded with blanks so the right border lines up.
 * @param options - title, rows, width, border color
 * @returns border + content + border rows
 */
export function renderFramed(options: {
  title: string;
  rows: readonly string[];
  width: number;
  color?: FrameColor;
},): string[] {
  const { title, width, color = "cyan", } = options;
  const inner = Math.max(0, width - 2,);
  const colorCode = themeFgAnsi(FRAME_TOKENS[color],);
  const reset = colorCode === "" ? "" : "\x1b[39m";

  const label = ` ${title} `;
  const labelCut = truncateToWidth(label, Math.max(0, inner,),);
  const topPad = Math.max(0, inner - visibleWidth(labelCut,),);
  const top = `${colorCode}${glyph("topLeft",)}${reset}${labelCut}${padding(topPad,)}${colorCode}${
    glyph("topRight",)
  }${reset}`;

  const bottom = `${colorCode}${glyph("bottomLeft",)}${glyph("horizontal",).repeat(inner,)}${
    glyph("bottomRight",)
  }${reset}`;

  const body = options.rows.map((raw,) => {
    const line = tagsToAnsi(raw,);
    const cut = truncateToWidth(line, inner,);
    const pad = Math.max(0, inner - visibleWidth(cut,),);
    return `${colorCode}${glyph("vertical",)}${reset}${cut}${padding(pad,)}${colorCode}${glyph("vertical",)}${reset}`;
  },);

  return [top, ...body, bottom,];
}
