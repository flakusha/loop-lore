// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Matches a UTF-16 high surrogate: paired (astral) or unpaired. */
const HIGH_SURROGATE = /[\uD800-\uDBFF]/;

/**
 * Truncate a string to at most `maxLen` characters, appending "…" when
 * truncated.
 * @param s - the string to truncate
 * @param maxLen - maximum length including the ellipsis
 * @returns the string unchanged when short enough, else a prefix plus "…"
 */
export function truncateWithEllipsis(s: string, maxLen: number,): string {
  if (maxLen <= 0) { return ""; }
  if (s.length <= maxLen) { return s; }
  if (!HIGH_SURROGATE.test(s,)) {
    return `${s.slice(0, maxLen - 1,)}…`;
  }
  // Astral characters present: cut on code points so no surrogate pair
  // is split. The result holds at most `maxLen` characters including the
  // ellipsis.

  let out = "";
  let i = 0;
  let truncated = false;
  for (const ch of s) {
    if (i >= maxLen - 1) {
      truncated = true;
      break;
    }

    out += ch;
    i++;
  }

  // The unit-length fast path can miss a short astral string (e.g. two
  // emoji at maxLen 3): never return a "truncation" longer than the input.
  if (!truncated) { return s; }

  return `${out}…`;
}
