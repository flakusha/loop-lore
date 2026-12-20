// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { readdirSync, statSync, } from "node:fs";
import { HASHED_ASSET_PATTERN, } from "../content/hash-injection";

interface HashedDirIndex {
  mtimeMs: number;
  entries: Map<string, number>;
}

// A directory's mtime changes when an entry is added, removed, or renamed -
// exactly when the hashed sibling set changes (a rebuild writes a new hash).
// The index memoizes readdir + per-entry stat behind that one cheap stat.
const hashedDirIndexCache = new Map<string, HashedDirIndex>();

function statMtimeMs(path: string,): number | undefined {
  try {
    return statSync(path,).mtimeMs;
  } catch {
    return undefined;
  }
}

function readHashedDir(dir: string,): Map<string, number> | null {
  const entries = new Map<string, number>();
  try {
    for (const entry of readdirSync(dir,)) {
      const mtimeMs = statMtimeMs(`${dir}/${entry}`,);
      // best-effort: a file that vanished is not a candidate
      if (mtimeMs !== undefined) { entries.set(entry, mtimeMs,); }
    }
  } catch {
    return null;
  }

  return entries;
}

function hashedDirIndex(dir: string,): Map<string, number> | null {
  const mtimeMs = statMtimeMs(dir,);
  if (mtimeMs === undefined) {
    hashedDirIndexCache.delete(dir,);
    return null;
  }

  const cached = hashedDirIndexCache.get(dir,);
  if (cached?.mtimeMs === mtimeMs) { return cached.entries; }

  const entries = readHashedDir(dir,);
  if (entries === null) {
    hashedDirIndexCache.delete(dir,);
    return null;
  }

  hashedDirIndexCache.set(dir, { mtimeMs, entries, },);
  return entries;
}

/**
 * Resolve a bare build-output name (`/alpine-init.js`) to its content-hashed
 * sibling (`/alpine-init-abc12345.js`). `build:frontend` rewrites only static
 * HTML; view templates render from `src/views` and keep the bare names, so
 * this fallback is what keeps rendered pages from 404ing their bundles.
 * @param publicPath - absolute candidate path under the public dir
 * @returns the hashed sibling's absolute path, or `null` when none matches.
 */
export function resolveHashedVariant(publicPath: string,): string | null {
  const slash = publicPath.lastIndexOf("/",);
  const dir = slash === -1 ? "." : publicPath.slice(0, slash,);
  const name = publicPath.slice(slash + 1,);
  const dot = name.lastIndexOf(".",);
  if (dot <= 0) { return null; }

  const entries = hashedDirIndex(dir,);
  if (entries === null) { return null; }

  const ext = name.slice(dot,);
  const stem = name.slice(0, dot,);
  // Repeated builds leave several hashed siblings. Choose the newest by mtime
  // so a bare name resolves to the current build; equal mtimes break by
  // filename so the result never depends on readdirSync order.
  let bestEntry: string | null = null;
  let bestMtime = -Infinity;
  for (const [entry, mtimeMs,] of entries) {
    if (
      entry !== name &&
      entry.startsWith(`${stem}-`,) &&
      entry.endsWith(ext,) &&
      HASHED_ASSET_PATTERN.test(entry,)
    ) {
      if (
        bestEntry === null ||
        mtimeMs > bestMtime ||
        (mtimeMs === bestMtime && entry < bestEntry)
      ) {
        bestEntry = entry;
        bestMtime = mtimeMs;
      }
    }
  }

  return bestEntry === null ? null : `${dir}/${bestEntry}`;
}
