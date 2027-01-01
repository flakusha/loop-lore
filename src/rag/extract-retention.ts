// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Rag-extract temp retention sweep (F8, R2-5).
 *
 * Mirrors the proven spill sweep (`pruneOrphanSpills` in
 * `src/async/spill-retention.ts`) for the system-temp extraction scratch
 * dirs F5b creates under `appTmpRoot("rag-extract")/<uuid>/`. Temp is
 * never DB-referenced by design, so "kept" = in-flight (registered by the
 * active ingest) ∪ younger than the grace floor. Counts-only logging:
 * never filenames, content, or user/doc ids.
 */
import fs from "node:fs";
import path from "node:path";
import { getLogger, } from "../logger";
import { appTmpRoot, } from "../test-utils/tmp-root";

// ponytail: fixed constants until the F4 config section lands (sibling lane
// owns the rag-extract knobs); defaults are the round-3 P2 pins.
/** Age past which an unreferenced extract dir is deleted: 24 h. */
export const RAG_EXTRACT_TTL_MS = 24 * 60 * 60 * 1000;
/** Never delete a dir younger than this, whatever the TTL/cap says: 1 h. */
export const RAG_EXTRACT_GRACE_FLOOR_MS = 60 * 60 * 1000;
/** Total rag-extract bytes kept on disk; oldest-first eviction above: 512 MiB. */
export const RAG_EXTRACT_BYTE_CAP_BYTES = 512 * 1024 * 1024;

/**
 * Live extract dirs of in-flight ingests. The ingest producer (F5b)
 * registers its scratch dir before extraction and unregisters in a
 * finally; the sweep skips registered dirs unconditionally.
 */
const activeDirs = new Set<string>();

/**
 * Mark an extract scratch dir as in-flight so the sweep never deletes it.
 * @param dir - scratch dir created for the running ingest
 */
export function trackActiveExtractDir(dir: string,): void {
  activeDirs.add(path.resolve(dir,),);
}

/**
 * Release a previously tracked extract dir (ingest finished or failed).
 * @param dir - scratch dir to release
 */
export function untrackActiveExtractDir(dir: string,): void {
  activeDirs.delete(path.resolve(dir,),);
}

/** @returns snapshot of currently tracked in-flight extract dirs. */
export function activeExtractDirs(): ReadonlySet<string> {
  return new Set(activeDirs,);
}

/** Outcome of one sweep: counts and bytes only, never names. */
export interface RagExtractSweepResult {
  /** Candidate scratch dirs examined under the rag-extract root. */
  scanned: number;
  /** Scratch dirs deleted (age-pruned + cap-evicted). */
  pruned: number;
  /** Total bytes freed across deleted dirs. */
  bytesFreed: number;
}

interface ExtractEntry {
  dirPath: string;
  mtimeMs: number;
  size: number;
}

/** Total file bytes under a dir, symlink-free and race-tolerant. */
function dirSizeBytes(root: string,): number {
  let total = 0;
  let names: string[];
  try {
    names = fs.readdirSync(root,);
  } catch {
    return 0; // raced away by its owner/sweeper
  }

  for (const name of names) {
    const entry = path.join(root, name,);
    try {
      const stat = fs.lstatSync(entry,);
      if (stat.isSymbolicLink()) { continue; }
      total += stat.isDirectory() ? dirSizeBytes(entry,) : stat.size;
    } catch {
      /* raced with another writer/sweeper */
    }
  }

  return total;
}

/** Remove a scratch dir tree; races with the owning ingest are tolerated. */
function removeExtractDir(dirPath: string,): boolean {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true, },);
    return true;
  } catch {
    return false;
  }
}

/**
 * Sweep `appTmpRoot("rag-extract")`: delete unreferenced dirs older than
 * the TTL, then evict oldest-first while total bytes exceed the cap.
 * In-flight (tracked) dirs and dirs younger than the grace floor are
 * always kept; only own subdirectories are touched — foreign files,
 * symlinks, and anything escaping the resolved root survive untouched.
 * @param opts - test seams (`now`, `dir`, `ttlMs`, `byteCapBytes`, `activeDirs`)
 * @returns counts-only sweep result; re-running is a no-op
 */
export function pruneRagExtractTemp(
  opts: {
    now?: number;
    dir?: string;
    ttlMs?: number;
    byteCapBytes?: number;
    activeDirs?: ReadonlySet<string>;
  } = {},
): RagExtractSweepResult {
  const dir = opts.dir ?? appTmpRoot("rag-extract",);
  const now = opts.now ?? Date.now();
  // Grace floor: the effective TTL never drops below 1 h, so a misconfigured
  // sub-hour TTL can still never reap a dir an ingest may be chunking in.
  const ttlMs = Math.max(opts.ttlMs ?? RAG_EXTRACT_TTL_MS, RAG_EXTRACT_GRACE_FLOOR_MS,);
  const byteCap = opts.byteCapBytes ?? RAG_EXTRACT_BYTE_CAP_BYTES;
  const capEnabled = Number.isFinite(byteCap,) && byteCap > 0;
  const active = new Set([...(opts.activeDirs ?? activeDirs),].map((entry,) => path.resolve(entry,)),);

  let rootReal: string;
  try {
    rootReal = fs.realpathSync(dir,);
  } catch {
    return { scanned: 0, pruned: 0, bytesFreed: 0, }; // no rag-extract root yet
  }

  let names: string[];
  try {
    names = fs.readdirSync(dir,);
  } catch {
    return { scanned: 0, pruned: 0, bytesFreed: 0, };
  }

  const entries: ExtractEntry[] = [];
  for (const name of names) {
    const entryPath = path.join(dir, name,);
    try {
      const stat = fs.lstatSync(entryPath,);
      // Own entries only: scratch dirs, never foreign files or symlinks.
      if (stat.isSymbolicLink() || !stat.isDirectory()) { continue; }
      const resolved = path.resolve(entryPath,);
      if (resolved !== rootReal && !resolved.startsWith(rootReal + path.sep,)) { continue; }
      entries.push({ dirPath: resolved, mtimeMs: stat.mtimeMs, size: dirSizeBytes(resolved,), },);
    } catch {
      /* raced with another writer/sweeper */
    }
  }

  const ageCutoffMs = now - ttlMs;
  const graceCutoffMs = now - RAG_EXTRACT_GRACE_FLOOR_MS;
  let pruned = 0;
  let bytesFreed = 0;
  const removed = new Set<string>();

  const reap = (entry: ExtractEntry,): void => {
    if (removeExtractDir(entry.dirPath,)) {
      removed.add(entry.dirPath,);
      pruned++;
      bytesFreed += entry.size;
    }
  };

  for (const entry of entries) {
    if (active.has(entry.dirPath,) || entry.mtimeMs > ageCutoffMs) { continue; }
    reap(entry,);
  }

  if (capEnabled) {
    let totalBytes = entries
      .filter((entry,) => !removed.has(entry.dirPath,))
      .reduce((sum, entry,) => sum + entry.size, 0,);

    const oldestFirst = entries
      .filter((entry,) => !removed.has(entry.dirPath,) && !active.has(entry.dirPath,) && entry.mtimeMs <= graceCutoffMs)
      .sort((a, b,) => a.mtimeMs - b.mtimeMs);

    for (const entry of oldestFirst) {
      if (totalBytes <= byteCap) { break; }
      const before = pruned;
      reap(entry,);
      if (pruned > before) { totalBytes -= entry.size; }
    }
  }

  if (pruned > 0) {
    getLogger().child({ module: "rag-extract", },).info("pruned rag-extract temp dirs", {
      scanned: entries.length,
      pruned,
      bytesFreed,
    },);
  }

  return { scanned: entries.length, pruned, bytesFreed, };
}
