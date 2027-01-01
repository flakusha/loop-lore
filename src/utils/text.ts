// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Matches a UTF-16 high surrogate: paired (astral) or unpaired. */
const HIGH_SURROGATE = /[\uD800-\uDBFF]/;

/**
 * Truncate a string to at most `maxLen` UTF-16 code units, appending "…"
 * when truncated. The result's `.length` never exceeds `maxLen` (ellipsis
 * included), and a cut never splits a surrogate pair: the prefix is backed
 * off to a whole code point when the budget ends mid-pair.
 * @param s - the string to truncate
 * @param maxLen - maximum UTF-16 length including the ellipsis
 * @returns the string unchanged when short enough (`.length <= maxLen`),
 *   else a whole-code-point prefix plus "…"
 */
export function truncateWithEllipsis(s: string, maxLen: number,): string {
  if (maxLen <= 0) { return ""; }
  if (s.length <= maxLen) { return s; }
  if (!HIGH_SURROGATE.test(s,)) {
    return `${s.slice(0, maxLen - 1,)}…`;
  }
  // Astral characters present: fill a budget of maxLen - 1 units with whole
  // code points (2 units for a surrogate pair, 1 otherwise), so the result's
  // `.length` is at most maxLen including the ellipsis and no pair is split.

  const budget = maxLen - 1;
  let end = 0;
  while (end < s.length) {
    const code = s.codePointAt(end,) ?? 0;
    const width = code > 0xFFFF ? 2 : 1;
    if (end + width > budget) { break; }
    end += width;
  }

  // s.length > maxLen >= budget + 1 > end, so this is always a real
  // truncation and the ellipsis is always appended.
  return `${s.slice(0, end,)}…`;
}
