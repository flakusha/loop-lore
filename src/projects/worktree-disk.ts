// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * worktree-disk.ts — bounded per-worktree disk usage for the live probe.
 *
 * Unknown (`null`) beats a partial lie: exceeding either cap, an
 * unreadable root/entry/dir, or a missing root all yield `null`.
 * `.git` entries are skipped entirely (a linked worktree's `.git` is a
 * pointer file; shared objects live in the common dir and counting them
 * per-worktree double-counts). Symlinks count their own lstat size and
 * are never followed or descended into.
 */
import { lstatSync, readdirSync, } from "node:fs";
import { join, } from "node:path";

/** Entry ceiling per worktree walk; past it the sum is unknown. */
export const WORKTREE_DISK_MAX_ENTRIES = 100_000;
/** Depth ceiling per walk (root = 0); past it the sum is unknown. */
export const WORKTREE_DISK_MAX_DEPTH = 32;

/** Injectable walk bounds (tests pass tiny caps). */
export interface WorktreeDiskOptions {
  maxEntries?: number;
  maxDepth?: number;
}

/**
 * Sum regular-file sizes under `root` via lstat, bounded and fail-soft.
 * @returns total bytes, or null when the bound is exceeded or any
 * entry/dir (including the root) cannot be read. Never throws.
 */
export function sumWorktreeDiskBytes(root: string, opts?: WorktreeDiskOptions,): number | null {
  const maxEntries = opts?.maxEntries ?? WORKTREE_DISK_MAX_ENTRIES;
  const maxDepth = opts?.maxDepth ?? WORKTREE_DISK_MAX_DEPTH;
  let total = 0;
  let visited = 0;
  try {
    const rootStat = lstatSync(root,);
    visited += 1;
    if (visited > maxEntries) { return null; }
    if (rootStat.isSymbolicLink() || rootStat.isFile()) { return rootStat.size; }
    if (!rootStat.isDirectory()) { return 0; }
    const stack: { dir: string; depth: number }[] = [{ dir: root, depth: 0, },];
    while (stack.length > 0) {
      const { dir, depth, } = stack.pop()!;
      if (depth > maxDepth) { return null; }
      for (const name of readdirSync(dir,)) {
        if (name === ".git") { continue; }
        visited += 1;
        if (visited > maxEntries) { return null; }
        const stat = lstatSync(join(dir, name,),);
        if (stat.isDirectory()) {
          stack.push({ dir: join(dir, name,), depth: depth + 1, },);
        } else {
          total += stat.size;
        }
      }
    }

    return total;
  } catch {
    return null;
  }
}
