// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Whole-word tokenization shared by keyword-matching hooks.
 *
 * Splits content on non-alphanumeric runs and lowercases, so keyword lookups
 * match complete words: "unhappy" never matches "happy" and "excitement"
 * never matches "excited".
 * @param content
 * @returns Lowercase whole-word tokens in encounter order.
 */
export function tokenizeContent(content: string,): string[] {
  return content.toLowerCase().split(/[^a-z0-9]+/,).filter((token,) => token.length > 0);
}
