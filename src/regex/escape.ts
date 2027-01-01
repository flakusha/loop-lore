// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RegExp escaping helper.
 *
 * Interpolation into `new RegExp(variable)` is only safe when the variable is
 * escaped first. Park the escaper here so a future interpolation ban has a
 * single helper to point at.
 *
 * @module regex/escape
 */

/**
 * Escape a string for literal interpolation into a RegExp.
 * @param text - Raw text to match literally.
 * @returns Text with all RegExp metacharacters escaped.
 */
export function escapeRegExp(text: string,): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&",);
}
