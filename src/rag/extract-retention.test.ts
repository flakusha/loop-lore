// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import fs from "node:fs";
import { tmpdir, } from "node:os";
import path from "node:path";
import { createLogger, getLogger, setGlobalLogger, } from "../logger";
import {
  activeExtractDirs,
  pruneRagExtractTemp,
  RAG_EXTRACT_BYTE_CAP_BYTES,
  RAG_EXTRACT_GRACE_FLOOR_MS,
  RAG_EXTRACT_TTL_MS,
  trackActiveExtractDir,
  untrackActiveExtractDir,
} from "./extract-retention";

// Under `bun test --isolate` the preload skips its shared-process guard, so
// nothing initializes the root logger; give this file a quiet one if absent.
try {
  getLogger();
} catch {
  setGlobalLogger(createLogger({ level: "error", },),);
}

const HOUR_MS = 60 * 60 * 1000;

let root: string;
let outsideRoot: string;
let ownedParents: string[];
let now: number;

beforeEach(() => {
  // Unique parent per test: this suite needs isolation from the tree, so each
  // test gets its own mkdtemp parent — no two tests (even across parallel bun
  // workers) ever share a scratch parent directory.
  const parent = fs.mkdtempSync(path.join(tmpdir(), "rag-extract-test-",),);
  ownedParents = [parent,];
  root = fs.mkdtempSync(path.join(parent, "root-",),);
  outsideRoot = fs.mkdtempSync(path.join(parent, "outside-",),);
  now = Date.now();
},);

afterEach(() => {
  try {
    // Leak containment: an unbalanced track (test failure mid-body) must not
    // poison the module-level registry for the next test in this worker.
    for (const dir of activeExtractDirs()) {
      if (
        dir === root || dir.startsWith(root + path.sep,) ||
        dir === outsideRoot || dir.startsWith(outsideRoot + path.sep,)
      ) {
        untrackActiveExtractDir(dir,);
      }
    }
  } finally {
    for (const dir of ownedParents) {
      fs.rmSync(dir, { recursive: true, force: true, },);
    }
  }
},);

/** Create a scratch dir holding one file of `bytes`, mtime backdated by ageMs. */
function seedDir(base: string, name: string, ageMs: number, bytes: number,): string {
  const dir = path.join(base, name,);
  fs.mkdirSync(dir, { recursive: true, },);
  fs.writeFileSync(path.join(dir, "extracted.txt",), "x".repeat(bytes,),);
  const mtime = new Date(now - ageMs,);
  fs.utimesSync(dir, mtime, mtime,);
  return dir;
}

describe("pruneRagExtractTemp", () => {
  test("pins match round-3 P2 (24h TTL, 1h grace floor, 512MiB cap)", () => {
    expect(RAG_EXTRACT_TTL_MS,).toBe(24 * HOUR_MS,);
    expect(RAG_EXTRACT_GRACE_FLOOR_MS,).toBe(HOUR_MS,);
    expect(RAG_EXTRACT_BYTE_CAP_BYTES,).toBe(512 * 1024 * 1024,);
    // A sub-floor TTL cannot reap young dirs: 30-minute-old survives ttlMs=1min.
    const young = seedDir(root, "young", 30 * 60 * 1000, 10,);
    const result = pruneRagExtractTemp({ dir: root, now, ttlMs: 60 * 1000, },);
    expect(result.pruned,).toBe(0,);
    expect(fs.existsSync(young,),).toBe(true,);
  });

  test("deletes only stale owned dirs; fresh, in-flight, foreign, symlink survive", () => {
    const stale = seedDir(root, "stale", 25 * HOUR_MS, 100,);
    const fresh = seedDir(root, "fresh", 60 * 1000, 100,);
    const inFlight = seedDir(root, "in-flight", 72 * HOUR_MS, 100,);
    const foreign = path.join(root, "foreign.txt",);
    fs.writeFileSync(foreign, "keep me",);
    const old = new Date(now - 72 * HOUR_MS,);
    fs.utimesSync(foreign, old, old,);
    const outsideTarget = seedDir(outsideRoot, "outside-target", 72 * HOUR_MS, 10,);
    const link = path.join(root, "link-out",);
    fs.symlinkSync(outsideTarget, link, "dir",);

    trackActiveExtractDir(inFlight,);
    try {
      const result = pruneRagExtractTemp({ dir: root, now, },);
      expect(result.pruned,).toBe(1,);
      expect(result.bytesFreed,).toBe(100,);
      expect(fs.existsSync(stale,),).toBe(false,);
      expect(fs.existsSync(fresh,),).toBe(true,);
      expect(fs.existsSync(inFlight,),).toBe(true,);
      expect(fs.existsSync(foreign,),).toBe(true,);
      expect(fs.existsSync(outsideTarget,),).toBe(true,);
      expect(fs.lstatSync(link,).isSymbolicLink(),).toBe(true,);
    } finally {
      untrackActiveExtractDir(inFlight,);
    }
  });

  test("re-sweep is idempotent and untracked stale dirs become reapable", () => {
    const stale = seedDir(root, "stale", 30 * HOUR_MS, 50,);
    trackActiveExtractDir(stale,);
    try {
      expect(pruneRagExtractTemp({ dir: root, now, },).pruned,).toBe(0,);
    } finally {
      untrackActiveExtractDir(stale,);
    }

    expect(pruneRagExtractTemp({ dir: root, now, },).pruned,).toBe(1,);
    const again = pruneRagExtractTemp({ dir: root, now, },);
    expect(again,).toEqual({ scanned: 0, pruned: 0, bytesFreed: 0, },);
  });

  test("byte cap evicts oldest past-grace dirs, never younger than the grace floor", () => {
    const oldest = seedDir(root, "oldest", 3 * HOUR_MS, 600,);
    const newer = seedDir(root, "newer", 2 * HOUR_MS, 600,);
    const youngHuge = seedDir(root, "young-huge", 10 * 60 * 1000, 5000,);
    const result = pruneRagExtractTemp({ dir: root, now, byteCapBytes: 1000, },);
    // Total 6200 > 1000: oldest evicted first, then newer (still > cap);
    // young-huge stays despite the cap because it is inside the grace floor.
    expect(result.pruned,).toBe(2,);
    expect(result.bytesFreed,).toBe(1200,);
    expect(fs.existsSync(oldest,),).toBe(false,);
    expect(fs.existsSync(newer,),).toBe(false,);
    expect(fs.existsSync(youngHuge,),).toBe(true,);
  });

  test("missing root is a no-op sweep", () => {
    const missing = path.join(root, "does-not-exist",);
    expect(pruneRagExtractTemp({ dir: missing, now, },),).toEqual({ scanned: 0, pruned: 0, bytesFreed: 0, },);
  });

  test("regression: unbalanced track is contained by harness cleanup", () => {
    // Simulate the leak vector: an earlier test tracked a dir but "forgot" to
    // untrack it (as happens when an expect throws before the finally).
    const leaked = seedDir(root, "leaked", 30 * HOUR_MS, 10,);
    trackActiveExtractDir(leaked,);
    expect(activeExtractDirs(),).toContain(path.resolve(leaked,),);
    // With the leak still live, the next sweep must still protect the dir.
    expect(
      pruneRagExtractTemp({ dir: root, now: now + 48 * HOUR_MS, },).pruned,
    ).toBe(0,);

    // Harness containment: untrack everything under the owned parents, then
    // assert the module registry no longer holds the leaked dir.
    for (const dir of activeExtractDirs()) {
      if (dir.startsWith(root + path.sep,)) { untrackActiveExtractDir(dir,); }
    }

    expect(activeExtractDirs(),).not.toContain(path.resolve(leaked,),);
    // And the now-untracked dir is reapable by the next sweep.
    expect(
      pruneRagExtractTemp({ dir: root, now: now + 48 * HOUR_MS, },).pruned,
    ).toBe(1,);
  });
});
