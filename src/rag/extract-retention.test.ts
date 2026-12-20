// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  pruneRagExtractTemp,
  RAG_EXTRACT_BYTE_CAP_BYTES,
  RAG_EXTRACT_GRACE_FLOOR_MS,
  RAG_EXTRACT_TTL_MS,
  trackActiveExtractDir,
  untrackActiveExtractDir,
} from "./extract-retention";

const HOUR_MS = 60 * 60 * 1000;

let root: string;
let outsideRoot: string;
let now: number;

beforeEach(() => {
  const scratch = path.join(process.cwd(), ".tmp", "rag-extract-tests",);
  fs.mkdirSync(scratch, { recursive: true, },);
  root = fs.mkdtempSync(path.join(scratch, "root-",),);
  outsideRoot = fs.mkdtempSync(path.join(scratch, "outside-",),);
  now = Date.now();
},);

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true, },);
  fs.rmSync(outsideRoot, { recursive: true, force: true, },);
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
    expect(pruneRagExtractTemp({ dir: root, now, },).pruned,).toBe(0,);
    untrackActiveExtractDir(stale,);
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
});
