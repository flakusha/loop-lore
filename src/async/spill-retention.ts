// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import fs from "node:fs";
import path from "node:path";
import type { DB, } from "../db/schema";
import { getLogger, } from "../logger";
import { spillRootDir, } from "./spill";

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
 * Retention cap for spill files nothing references any more. Phase 3 of
 * `runOffloadPass` only deletes spills it can map back to an `expired` row;
 * files orphaned by DB resets, deleted rows, or aborted runs would otherwise
 * grow unbounded (observed: 279 never-pruned `.json.gz` files in a dev
 * checkout). This sweep removes any `*.json.gz` older than 2× TTL that no
 * `request_results.offload_path` references, across every per-process namespace
 * under `SPILL_ROOT`. Files still referenced by any row — regardless of row
 * status — are always kept.
 * @param database - Kysely handle
 * @param opts - ttlMs sets the 2× age cutoff; `now`/`dir` are test seams.
 * @param opts.ttlMs
 * @param opts.now
 * @param opts.dir
 * @returns number of orphaned spill files removed.
 *
 * Byte-cap eviction is deferred: no async/offload config key exists for a
 * spill byte cap, and adding a config schema surface solely for it is outside
 * the row-lifecycle pass (see FIXED-gap-closure-1219-laneE.md).
 */
export async function pruneOrphanSpills(
  database: Kysely<DB>,
  opts: { ttlMs: number; now?: number; dir?: string },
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
  const found = collectSpillFiles(dir,);
  const candidates: string[] = [];
  for (const filePath of found) {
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

  // Clean namespaces on BOTH exit paths: a dead process's namespace can be empty
  // (or emptied by an earlier sweep) while still leaving its directory behind.
  if (candidates.length === 0) {
    removeEmptyNamespaces(dir,);
    return 0;
  }

  // Chunked IN query (SQLite host-parameter limit) — anything referenced by
  // any row survives, so a chunking race can only over-retain, never delete.
  const referenced = new Set<string>();
  const CHUNK = 500;
  for (let i = 0; i < candidates.length; i += CHUNK) {
    const rows = await database
      .selectFrom("request_results",)
      .select("offload_path",)
      .where("offload_path", "in", candidates.slice(i, i + CHUNK,),)
      .execute();

    for (const row of rows) {
      if (row.offload_path !== null) { referenced.add(row.offload_path,); }
    }
  }

  let pruned = 0;
  for (const filePath of candidates) {
    if (referenced.has(filePath,)) { continue; }
    try {
      fs.unlinkSync(filePath,);
      pruned++;
    } catch { /* raced with another writer — keep going */ }
  }

  if (pruned > 0) {
    log.info("pruned orphaned spill files", { pruned, scanned: candidates.length, },);
  }

  removeEmptyNamespaces(dir,);
  return pruned;
}
