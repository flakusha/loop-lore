// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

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
  return `${s.slice(0, maxLen - 1,)}…`;
}
