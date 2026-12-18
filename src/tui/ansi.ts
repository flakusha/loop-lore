// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * blessed-tag → ANSI SGR conversion.
 *
 * The display formatters (`chat/display.ts`, `harness/display.ts`,
 * `models-display.ts`) emit blessed-style tags (`{bold}…{/bold}`, `{red-fg}`)
 * and stayed untouched by the pi-tui migration; pi-tui has no tag parser, so
 * this module converts their output to inline ANSI at the render boundary.
 * `{open}`/`{close}` (the output of `escapeMarkup`) become literal braces, so
 * escaped untrusted text renders as the user typed it.
 *
 * Color tags resolve from the active pi-tui theme at render time; before the
 * theme is initialized they degrade to plain text.
 */

import { theme, type ThemeColor, } from "./pi";

/** SGR attribute openers — theme-neutral. */
const ATTR_OPENERS: Record<string, string> = {
  bold: "\x1b[1m",
  italic: "\x1b[3m",
  underline: "\x1b[4m",
};

/** SGR closer per attribute tag. */
const ATTR_CLOSERS: Record<string, string> = {
  bold: "\x1b[22m",
  italic: "\x1b[23m",
  underline: "\x1b[24m",
};

/** blessed foreground tags → pi-tui theme tokens. */
const COLOR_TOKENS: Record<string, ThemeColor> = {
  "red-fg": "error",
  red: "error",
  "green-fg": "success",
  green: "success",
  "yellow-fg": "warning",
  yellow: "warning",
  "blue-fg": "border",
  blue: "border",
  "magenta-fg": "mdCode",
  magenta: "mdCode",
  "cyan-fg": "accent",
  cyan: "accent",
  "white-fg": "text",
  white: "text",
  "gray-fg": "muted",
  gray: "muted",
  // blessed's bold-with-color-3 compound tag (used by the chat picker's
  // pinned marker): bold + warning foreground.
  "bold-fg3": "warning",
};

const COLOR_CLOSE = "\x1b[39m";

/**
 * True when the `NO_COLOR` convention (set and non-empty) asks for plain
 * output. Read per call so a wrapper or test can toggle it.
 * @returns whether color output is opted out
 */
export function noColor(): boolean {
  return Boolean(process.env.NO_COLOR,);
}

/**
 * Theme foreground SGR for `color`, or an empty string before theme init
 * (plain-text fallback).
 * @param color - semantic theme token
 */
export function themeFgAnsi(color: ThemeColor,): string {
  if (typeof theme === "undefined" || noColor()) { return ""; }
  return theme.getFgAnsi(color,);
}

function openAnsi(name: string,): string {
  const attr = ATTR_OPENERS[name];
  if (attr !== undefined) { return attr; }
  const token = COLOR_TOKENS[name];
  if (token === undefined || typeof theme === "undefined") { return ""; }
  if (name === "bold-fg3") { return `${ATTR_OPENERS.bold}${theme.getFgAnsi(token,)}`; }
  return theme.getFgAnsi(token,);
}

function closeAnsi(name: string,): string {
  const attr = ATTR_CLOSERS[name];
  if (attr !== undefined) { return attr; }
  if (COLOR_TOKENS[name] === undefined || typeof theme === "undefined") { return ""; }
  if (name === "bold-fg3") { return `${ATTR_CLOSERS.bold}${COLOR_CLOSE}`; }
  return COLOR_CLOSE;
}

/**
 * Convert blessed-style tag markup to ANSI escape sequences.
 *
 * Unknown tags are stripped (blessed rendered them as nothing when parsed;
 * stripping keeps width accounting honest). `{open}`/`{close}` map to literal
 * braces so `escapeMarkup`-escaped text survives the round trip.
 * @param text - tagged line from a display formatter
 * @returns ANSI-styled line safe to feed a pi-tui component
 */
export function tagsToAnsi(text: string,): string {
  return text.replace(/\{(\/?)([a-z0-9-]+)\}/gi, (whole, slash: string, name: string,): string => {
    if (name === "open") { return slash ? whole : "{"; }
    if (name === "close") { return slash ? whole : "}"; }
    // NO_COLOR strips every style tag too: keeping bold/italic while dropping
    // color would leave half-converted markup and one stray reset per tag.
    if (noColor()) { return ""; }
    return slash ? closeAnsi(name,) : openAnsi(name,);
  },);
}
