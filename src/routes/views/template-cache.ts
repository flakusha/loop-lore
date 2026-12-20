// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { readFileSync, statSync, } from "node:fs";

/**
 * Template files keyed by path and mtime: a render reuses the cached markup
 * until the file changes on disk, so dev edits hot-reload while production
 * renders pay one statSync instead of a full read. Same exact-invalidation
 * shape as the hashed-asset lookup (views/hashed-assets.ts).
 */
const templateCache = new Map<string, { mtimeMs: number; content: string }>();

/**
 * @param filePath - template file to read
 * @returns its contents, or null when it does not exist
 */
export function readCachedTemplate(filePath: string,): string | null {
  const stat = statSync(filePath, { throwIfNoEntry: false, },);
  if (!stat) { return null; }
  const cached = templateCache.get(filePath,);
  if (cached?.mtimeMs === stat.mtimeMs) { return cached.content; }

  const content = readFileSync(filePath, "utf8",);
  templateCache.set(filePath, { mtimeMs: stat.mtimeMs, content, },);
  return content;
}
