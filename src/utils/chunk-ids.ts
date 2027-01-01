// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Split `ids` into chunks of at most `size`.
 * @param ids
 * @param size
 * @returns {string[][]}
 */
export function chunkIds(ids: readonly string[], size: number,): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    out.push([...ids.slice(i, i + size,),],);
  }

  return out;
}
