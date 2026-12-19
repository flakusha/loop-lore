// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import fs from "node:fs";
import path from "node:path";
import type { DB, } from "../db/schema";
import { getLogger, } from "../logger";
import { spillRootDir, } from "./spill";

/** Default cap on total spill bytes kept on disk: 1 GiB. */
const DEFAULT_SPILL_BYTE_CAP_BYTES = 1024 * 1024 * 1024;

/**
 * Every `*.json.gz` spill file under `dir`, descending one level into
 * per-process namespace directories (`<SPILL_ROOT>/<pid>/`) so leftovers from a
 * dead process are collectable. Unreadable entries are skipped, not thrown on:
 * a sweep racing another sweep is normal.
 * @param dir - spill root to scan.
 * @returns absolute paths to the spill files found.
 */
function collectSpillFiles(dir: string,): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir,);
  } catch {
    return []; // no spill dir yet — nothing to sweep
  }

  const found: string[] = [];
  for (const name of names) {
    const entry = path.join(dir, name,);
    if (name.endsWith(".json.gz",)) {
      found.push(entry,);
      continue;
    }

    let inner: string[];
    try {
      if (!fs.statSync(entry,).isDirectory()) { continue; }
      inner = fs.readdirSync(entry,);
    } catch {
      continue;
    }

    for (const leaf of inner) {
      if (leaf.endsWith(".json.gz",)) { found.push(path.join(entry, leaf,),); }
    }
  }

  return found;
}

/**
 * Drop per-process namespace directories the sweep has emptied, so the root's
 * entry count stays bounded instead of growing one dir per process that ever
 * spilled. Never removes `dir` itself, and never a non-empty child.
 *
 * RACE: a sibling process can be mid-`spill()` in a directory that is empty at
 * this instant (it creates the dir, compresses, then writes), so this CAN
 * rmdir a live namespace out from under it. `spill()` absorbs that with a
 * single ENOENT retry; do not "optimise" the retry away without re-reading it.
 * @param dir - spill root whose child namespaces are candidates for removal.
 */
function removeEmptyNamespaces(dir: string,): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir,);
  } catch {
    return;
  }

  for (const name of names) {
    const child = path.join(dir, name,);
    try {
      if (!fs.statSync(child,).isDirectory()) { continue; }
      if (fs.readdirSync(child,).length > 0) { continue; }
      fs.rmdirSync(child,);
    } catch { /* a sibling sweep already took it — nothing left to clean */ }
  }
}

function isProcessAlive(pid: number,): boolean {
  try {
    process.kill(pid, 0,);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/**
 * True when `filePath` sits in a numeric per-process namespace whose process
 * is gone. Such files are unreachable once older than one TTL (rows expire
 * at TTL), so the sweep collects them at TTL instead of 2×TTL — dead test
 * and CLI workers otherwise accumulate for the full double window, and the
 * app-server sweep may not run at all on dev machines.
 * @param filePath - spill file path under the sweep root
 * @returns true for a dead-process namespace file
 */
function isDeadNamespaceFile(filePath: string,): boolean {
  const ns = path.basename(path.dirname(filePath,),);
  if (!/^\d+$/.test(ns,)) { return false; }
  const pid = Number(ns,);
  return pid !== process.pid && !isProcessAlive(pid,);
}

/**
 * Spill files old enough to collect: past the full TTL cutoff, or past one
 * TTL inside a dead process namespace.
 * @param dir - spill root to scan
 * @param cutoffMs - 2xTTL cutoff
 * @param deadPidCutoffMs - 1xTTL cutoff for dead-process namespaces
 * @returns candidate file paths.
 */
function collectAgeCandidates(dir: string, cutoffMs: number, deadPidCutoffMs: number,): string[] {
  const candidates: string[] = [];
  for (const filePath of collectSpillFiles(dir,)) {
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(filePath,).mtimeMs;
    } catch {
      /* raced with another writer/sweeper */ continue;
    }

    if (mtimeMs <= cutoffMs || (mtimeMs <= deadPidCutoffMs && isDeadNamespaceFile(filePath,))) {
      candidates.push(filePath,);
    }
  }

  return candidates;
}

/**
 * Paths a live (non-expired) `request_results` row still points at. Chunked
 * because SQLite caps host parameters per statement.
 * @param database - Kysely handle
 * @param paths - candidate spill file paths
 * @returns set of paths that must never be evicted.
 */
async function liveReferencedPaths(database: Kysely<DB>, paths: string[],): Promise<Set<string>> {
  const referenced = new Set<string>();
  const CHUNK = 500;
  for (let i = 0; i < paths.length; i += CHUNK) {
    const chunk = paths.slice(i, i + CHUNK,);
    const rows = await database
      .selectFrom("request_results",)
      .select(["offload_path", "status",],)
      .where("offload_path", "in", chunk,)
      .execute();

    for (const row of rows) {
      if (row.offload_path !== null && row.status !== "expired") { referenced.add(row.offload_path,); }
    }
  }

  return referenced;
}

/**
 * Enforce a byte cap on the spill root after the age-based prune: evict the
 * oldest files first, but never a file a non-expired `request_results` row
 * still references. Unreferenced and expired-only files are the only
 * eviction candidates, so the cap can never break a live offload read.
 * @param database - Kysely handle
 * @param dir - spill root to bound
 * @param maxBytes - byte cap; files are evicted oldest-first until total <= maxBytes
 * @returns number of files evicted.
 */
async function evictOldestBeyondCap(
  database: Kysely<DB>,
  dir: string,
  maxBytes: number,
): Promise<number> {
  const entries: { path: string; size: number; mtimeMs: number }[] = [];
  let total = 0;
  for (const filePath of collectSpillFiles(dir,)) {
    try {
      const stat = fs.statSync(filePath,);
      entries.push({ path: filePath, size: stat.size, mtimeMs: stat.mtimeMs, },);
      total += stat.size;
    } catch {
      /* raced with another writer/sweeper */ continue;
    }
  }

  if (total <= maxBytes) { return 0; }

  const protectedPaths = await liveReferencedPaths(database, entries.map((entry,) => entry.path),);
  entries.sort((a, b,) => a.mtimeMs - b.mtimeMs);
  let evicted = 0;
  for (const entry of entries) {
    if (total <= maxBytes) { break; }
    if (protectedPaths.has(entry.path,)) { continue; }
    try {
      fs.unlinkSync(entry.path,);
      total -= entry.size;
      evicted++;
    } catch { /* raced with another writer — keep going */ }
  }

  return evicted;
}

/**
 * Rows referencing any of `paths`, as a set. Chunked for SQLite's
 * host-parameter limit; a chunking race can only over-retain, never delete.
 * @param database - Kysely handle
 * @param paths - spill file paths to look up
 * @returns offload paths named by at least one `request_results` row
 */
async function referencedPaths(database: Kysely<DB>, paths: string[],): Promise<Set<string>> {
  const referenced = new Set<string>();
  const CHUNK = 500;
  for (let i = 0; i < paths.length; i += CHUNK) {
    const rows = await database
      .selectFrom("request_results",)
      .select("offload_path",)
      .where("offload_path", "in", paths.slice(i, i + CHUNK,),)
      .execute();

    for (const row of rows) {
      if (row.offload_path !== null) { referenced.add(row.offload_path,); }
    }
  }

  return referenced;
}

/**
 * Evict oldest unreferenced spill files until the surviving total fits
 * `byteCap`. Referenced files are skipped, so the loop can run past the first
 * size-prefix and the total can stay above the cap when only referenced files
 * remain.
 * @param database - Kysely handle
 * @param files - path → mtime/size for every stat-able spill file
 * @param removed - paths the age pass already pruned
 * @param byteCap - positive, finite cap in bytes
 * @returns number of files evicted
 */
async function evictOverByteCap(
  database: Kysely<DB>,
  files: Map<string, { mtimeMs: number; size: number }>,
  removed: Set<string>,
  byteCap: number,
): Promise<number> {
  let total = 0;
  for (const [filePath, info,] of files) {
    if (!removed.has(filePath,)) { total += info.size; }
  }

  if (total <= byteCap) { return 0; }

  const oldestFirst = [...files.entries(),]
    .filter(([filePath,],) => !removed.has(filePath,))
    .sort(([pathA, a,], [pathB, b,],) => a.mtimeMs - b.mtimeMs || pathA.localeCompare(pathB,));

  const protectedPaths = await referencedPaths(database, oldestFirst.map(([filePath,],) => filePath),);
  let evicted = 0;
  for (const [filePath, info,] of oldestFirst) {
    if (total <= byteCap) { break; }
    if (protectedPaths.has(filePath,)) { continue; }
    try {
      fs.unlinkSync(filePath,);
      total -= info.size;
      evicted++;
    } catch { /* raced with another writer */ }
  }

  return evicted;
}

/**
 * Retention cap for spill files nothing references any more. Phase 3 of
 * `runOffloadPass` only deletes spills it can map back to an `expired` row;
 * files orphaned by DB resets, deleted rows, or aborted runs would otherwise
 * grow unbounded (observed: 279 never-pruned `.json.gz` files in a dev
 * checkout). This sweep removes any `*.json.gz` older than 2× TTL that no
 * `request_results.offload_path` references, across every per-process namespace
 * under `SPILL_ROOT`, then enforces an optional total-byte cap by evicting the
 * oldest unreferenced files. Files still referenced by any row — regardless of
 * row status — are always kept.
 * @param database - Kysely handle
 * @param opts - ttlMs sets the 2× age cutoff; byteCapBytes/maxBytes bound total spill bytes; `now`/`dir` are test seams.
 * @param opts.ttlMs
 * @param opts.byteCapBytes - max total bytes under `dir` (default {@link DEFAULT_SPILL_BYTE_CAP_BYTES});
 *   `0`, negative, or non-finite disables byte-cap eviction (age/orphan cleanup still runs).
 * @param opts.maxBytes - alias for byteCapBytes when byteCapBytes is unset.
 * @param opts.now
 * @param opts.dir
 * @returns number of spill files removed (age-pruned + cap-evicted).
 */
export async function pruneOrphanSpills(
  database: Kysely<DB>,
  opts: { ttlMs: number; now?: number; dir?: string; byteCapBytes?: number; maxBytes?: number },
): Promise<number> {
  const log = getLogger().child({ module: "async-offload", },);
  // Sweep the ROOT, not the current process namespace: spills are written to
  // `<SPILL_ROOT>/<pid>/`, so scanning one flat namespace would never collect
  // what a dead process left behind (BUG-test-async-store-offload-dir-fixed-path-race).
  // `spillRootDir()` is `SPILL_ROOT` in production; a test that called
  // `setOffloadDir` gets its own root instead, so a test's sweep can never
  // delete a concurrent process's spill files.
  const dir = opts.dir ?? spillRootDir();
  const now = opts.now ?? Date.now();
  const cutoffMs = now - 2 * opts.ttlMs;
  const deadPidCutoffMs = now - opts.ttlMs;
  const byteCap = opts.byteCapBytes ?? opts.maxBytes ?? DEFAULT_SPILL_BYTE_CAP_BYTES;
  const capEnabled = Number.isFinite(byteCap,) && byteCap > 0;
  const found = collectSpillFiles(dir,);
  const files = new Map<string, { mtimeMs: number; size: number }>();
  for (const filePath of found) {
    try {
      const stat = fs.statSync(filePath,);
      files.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, },);
    } catch {
      /* raced with another writer/sweeper */ continue;
    }
  }

  const candidates: string[] = [];
  for (const [filePath, info,] of files) {
    if (info.mtimeMs <= cutoffMs || (info.mtimeMs <= deadPidCutoffMs && isDeadNamespaceFile(filePath,))) {
      candidates.push(filePath,);
    }
  }

  // Clean namespaces on BOTH exit paths: a dead process's namespace can be empty
  // (or emptied by an earlier sweep) while still leaving its directory behind.
  if (candidates.length === 0 && !capEnabled) {
    removeEmptyNamespaces(dir,);
    return 0;
  }

  let pruned = 0;
  const removed = new Set<string>();

  // Age/orphan pass: anything referenced by any row survives, so a chunking
  // race can only over-retain, never delete.
  const referenced = await referencedPaths(database, candidates,);
  for (const filePath of candidates) {
    if (referenced.has(filePath,)) { continue; }
    try {
      fs.unlinkSync(filePath,);
      removed.add(filePath,);
      pruned++;
    } catch { /* raced with another writer — keep going */ }
  }

  if (capEnabled) { pruned += await evictOverByteCap(database, files, removed, byteCap,); }

  if (pruned > 0) {
    log.info("pruned orphaned spill files", { pruned, scanned: found.length, },);
  }

  removeEmptyNamespaces(dir,);
  return pruned;
}
