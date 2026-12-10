// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure HTML and SVG text escapers shared by browser and server code.
 *
 * Leaf module: imports nothing and references no runtime global, so the same
 * code runs in the browser bundle, under bun, and in workers.
 *
 * @module utils/html-escape
 */

/**
 * Escape a string for HTML text nodes and quoted attribute values.
 *
 * Encodes all five characters that can terminate a text node or a quoted
 * attribute value: `& < > " '`. HTML escaping only — values interpolated into
 * a URL path segment additionally need `encodeURIComponent`.
 *
 * @param str - raw, untrusted string
 * @returns the string with `& < > " '` replaced by entities
 */
export function escapeHtml(str: string,): string {
  return str
    .replaceAll("&", "&amp;",)
    .replaceAll("<", "&lt;",)
    .replaceAll(">", "&gt;",)
    .replaceAll('"', "&quot;",)
    .replaceAll("'", "&#x27;",);
}

/**
 * Escape a string for SVG/XML text content.
 *
 * Encodes `& < > "` only. An apostrophe is deliberately left alone: it carries
 * no meaning in XML text or double-quoted attributes, and re-encoding it would
 * change rendered labels for zero security gain.
 *
 * @param str - raw, untrusted string
 * @returns the string with `& < > "` replaced by entities
 */
export function escapeSvgText(str: string,): string {
  return str
    .replaceAll("&", "&amp;",)
    .replaceAll("<", "&lt;",)
    .replaceAll(">", "&gt;",)
    .replaceAll('"', "&quot;",);
}
