// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Lossless JSONL shard rotation for the two unbounded harness logs
 * (`executions.jsonl`, `reports.jsonl`).
 *
 * Sealing never deletes a record: the active hot file is copied into a bounded
 * gzip shard plus a 33 B fixed-width offset sidecar (offsets start at 0,
 * reusing `exec-index.ts`), a manifest is published atomically naming the
 * shard and a FRESH hot file, and only then is the old hot file retired.
 * Readers see hot + all shards as one logical append-only log.
 *
 * All-OS safety: every publish uses a fresh name written to `.tmp` under
 * `O_EXCL` then renamed; append and seal share one `O_EXCL` claim so they
 * never interleave. A crash mid-seal leaves an unreferenced collectable shard
 * and an intact source; the manifest never points at a half-written file.
 * No retention policy: RSI failure mining keeps all history forever.
 */
import fs from "node:fs";
import { join, } from "node:path";
import { gzipSync, } from "node:zlib";
import { jsonStringifyOr, safeJsonParse, } from "../utils";
import { formatIndexEntry, } from "./exec-index";

/** Bounded hot tail / sealed shard size (8 MiB uncompressed). */
export const DEFAULT_SEAL_BYTES = 8 * 1024 * 1024;

/** Which JSONL log a manifest/claim belongs to. */
export type RotationKind = "executions" | "reports";

/** One sealed, immutable gzip shard. */
export interface RotationShard {
  /** Gzip filename in the same directory as the manifest. */
  gz: string;
  /** 33 B per-line offset sidecar filename (offsets start at 0). */
  idx: string;
  /** Uncompressed byte size of the sealed content. */
  bytes: number;
  /** Number of JSONL lines in the shard. */
  lines: number;
}

/** Atomic publication record for one logical JSONL log. */
export interface RotationManifest {
  version: 1;
  kind: RotationKind;
  /** Current writable hot filename (fresh on every seal). */
  hot: string;
  /** Sealed shards, oldest first. */
  shards: RotationShard[];
}

/** Result of one append (which may have triggered a seal). */
export interface AppendResult {
  hotPath: string;
  idxPath: string;
  rotated: boolean;
}

const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

/** Default seal threshold; {@link setRotationSealBytes} is the test seam. */
let sealBytes = DEFAULT_SEAL_BYTES;

/**
 * Override the seal threshold for tests (0 disables rotation).
 * @param bytes - uncompressed byte threshold
 */
export function setRotationSealBytes(bytes: number,): void {
  sealBytes = bytes;
}

/** @returns the active seal threshold in bytes. */
export function getRotationSealBytes(): number {
  return sealBytes;
}

/** @param kind - log kind @returns the manifest filename */
export function manifestFilename(kind: RotationKind,): string {
  return `${kind}-manifest.json`;
}

/** @param kind - log kind @returns the O_EXCL claim filename */
export function claimFilename(kind: RotationKind,): string {
  return `.${kind}-rotation.claim`;
}

/** @param hot - hot JSONL filename @returns its matching 33 B sidecar filename */
export function sidecarFilename(hot: string,): string {
  return hot.replace(/\.jsonl$/, ".idx",);
}

/** @param name - filename @returns true when it is a safe bare basename */
function isSafeName(name: string,): boolean {
  return name !== "." && name !== ".." && SAFE_NAME.test(name,);
}

/**
 * Strict manifest validation: reject, never guess.
 * @param buf - raw manifest bytes
 * @param kind - expected log kind
 * @returns the manifest, or null when it is missing/malformed
 */
export function parseRotationManifest(buf: Buffer, kind: RotationKind,): RotationManifest | null {
  const parsed = safeJsonParse<unknown>(buf.toString("utf8",),);
  if (!parsed.ok) { return null; }
  const raw = parsed.value;

  if (typeof raw !== "object" || raw === null) { return null; }
  const obj = raw as Record<string, unknown>;
  if (obj["version"] !== 1 || obj["kind"] !== kind) { return null; }
  const hot = obj["hot"];
  const shards = obj["shards"];
  if (typeof hot !== "string" || !isSafeName(hot,) || !hot.endsWith(".jsonl",) || !Array.isArray(shards,)) {
    return null;
  }

  const out: RotationShard[] = [];
  for (const item of shards) {
    if (typeof item !== "object" || item === null) { return null; }
    const s = item as Record<string, unknown>;
    const gz = s["gz"];
    const idx = s["idx"];
    const bytes = s["bytes"];
    const lines = s["lines"];
    if (typeof gz !== "string" || !isSafeName(gz,)) { return null; }
    if (typeof idx !== "string" || !isSafeName(idx,)) { return null; }
    if (typeof bytes !== "number" || !Number.isSafeInteger(bytes,) || bytes < 0) { return null; }
    if (typeof lines !== "number" || !Number.isSafeInteger(lines,) || lines < 0) { return null; }
    out.push({ gz, idx, bytes, lines, },);
  }

  return { version: 1, kind, hot, shards: out, };
}

/** @returns the parsed manifest, or null when absent/invalid (legacy log) */
export function readRotationManifest(dir: string, kind: RotationKind,): RotationManifest | null {
  try {
    return parseRotationManifest(fs.readFileSync(join(dir, manifestFilename(kind,),),), kind,);
  } catch {
    return null;
  }
}

/** @param pid - candidate pid @returns true when that process exists */
function pidAlive(pid: number,): boolean {
  try {
    process.kill(pid, 0,);
    return true;
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** How long an empty/unreadable claim is trusted before reclaiming (mirrors backup claims). */
const CLAIM_STALE_MS = 5_000;
/** Bounded wait for a live holder to finish before giving up. */
const CLAIM_WAIT_MS = 1_000;

/** Block synchronously without spinning the CPU. @param ms - milliseconds */
function sleepSync(ms: number,): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4,),), 0, 0, ms,);
}

/** @param claim - claim path @returns trimmed claim content and mtime (0 when absent) */
function readClaim(claim: string,): { content: string; mtime: number } {
  try {
    return { content: fs.readFileSync(claim, "utf8",).trim(), mtime: fs.statSync(claim,).mtimeMs, };
  } catch {
    return { content: "", mtime: 0, };
  }
}

/** @param content - trimmed claim content @returns the pid when it is a bare positive integer */
function claimHolder(content: string,): number | null {
  const holder = Number(content,);
  if (content === "" || !Number.isInteger(holder,) || holder <= 0 || String(holder,) !== content) {
    return null;
  }

  return holder;
}

/**
 * Decide what to do with an existing claim: "wait" for a live/fresh holder
 * (throwing past the deadline) or "reclaim" a dead/aged one.
 * @throws {Error} When a live or fresh holder outlives the deadline
 */
function claimAction(claim: string, content: string, mtime: number, deadline: number,): "wait" | "reclaim" {
  const holder = claimHolder(content,);
  if (holder !== null) {
    if (!pidAlive(holder,)) { return "reclaim"; }
    // Same-process reentry can never succeed; a live peer may just be sealing,
    // so wait instead of dropping the append.
    if (holder === process.pid || Date.now() >= deadline) {
      throw new Error(`rotation claim ${claim} held by live pid ${holder}`,);
    }

    return "wait";
  }

  if (mtime === 0 || Date.now() - mtime >= CLAIM_STALE_MS) { return "reclaim"; }
  // Fresh empty/invalid claim: a live writer may be between open and pid
  // write, so leave it alone until it ages out (mirrors backup claims).
  if (Date.now() >= deadline) {
    throw new Error(`rotation claim ${claim} is unreadable and still fresh`,);
  }

  return "wait";
}

/**
 * Run `fn` under an `O_EXCL` claim shared by append and seal.
 * @throws {Error} When another live process holds the claim
 */
export function withRotationClaim<T,>(dir: string, kind: RotationKind, fn: () => T,): T {
  fs.mkdirSync(dir, { recursive: true, },);
  const claim = join(dir, claimFilename(kind,),);
  const deadline = Date.now() + CLAIM_WAIT_MS;
  let fd: number | null = null;
  for (let attempt = 0; attempt < 500 && fd === null; attempt++) {
    try {
      fd = fs.openSync(claim, "wx",);
      break;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") { throw error; }
    }

    const { content, mtime, } = readClaim(claim,);
    if (claimAction(claim, content, mtime, deadline,) === "wait") {
      sleepSync(10,);
      continue;
    }

    try {
      fs.unlinkSync(claim,);
    } catch { /* raced; retry re-checks */ }
  }

  if (fd === null) { throw new Error(`could not acquire rotation claim ${claim}`,); }
  fs.writeFileSync(fd, `${process.pid}\n`,);
  try {
    return fn();
  } finally {
    try {
      fs.closeSync(fd,);
    } catch { /* already closed */ }

    try {
      const text = fs.readFileSync(claim, "utf8",).split("\n", 1,)[0]?.trim();
      if (text === String(process.pid,)) { fs.unlinkSync(claim,); }
    } catch { /* raced release */ }
  }
}

/**
 * Publish a fresh file via `.tmp` + `O_EXCL` + rename.
 * @throws {Error} When a fresh temp file or rename fails
 */
function writeFresh(dir: string, name: string, data: Buffer,): void {
  const tmp = join(dir, `${name}.tmp-${process.pid}`,);
  const fd = fs.openSync(tmp, "wx",);
  try {
    fs.writeFileSync(fd, data,);
  } finally {
    fs.closeSync(fd,);
  }

  try {
    fs.renameSync(tmp, join(dir, name,),);
  } catch (error) {
    try {
      fs.unlinkSync(tmp,);
    } catch { /* tmp already gone */ }

    throw error;
  }
}

/**
 * Build a 33 B per-line sidecar for sealed content (offsets start at 0).
 * @param content - exact uncompressed shard bytes
 * @returns fixed-width sidecar bytes
 */
export function buildShardSidecar(content: Buffer,): Buffer {
  const entries: string[] = [];
  let offset = 0;
  for (const line of content.toString("utf8",).split("\n",)) {
    if (line.length === 0) { continue; }
    const length = Buffer.byteLength(line, "utf8",) + 1;
    entries.push(formatIndexEntry(offset, length,),);
    offset += length;
  }

  return Buffer.from(entries.join("",), "ascii",);
}

/**
 * Append one JSONL line to the current hot file, write its sidecar entry,
 * and seal into a gzip shard when the hot file reaches the threshold.
 * Call inside {@link withRotationClaim} so append and seal never interleave.
 * @param dir - harness directory
 * @param defaultHot - hot filename when no manifest exists
 * @param line - complete JSONL line including its trailing newline
 * @param kind - log kind
 * @returns the (possibly new) hot/sidecar paths and whether a seal occurred
 */
export function appendUnderClaim(
  dir: string,
  defaultHot: string,
  line: string,
  kind: RotationKind,
): AppendResult {
  const manifest = readRotationManifest(dir, kind,);
  const hot = manifest?.hot ?? defaultHot;
  const hotPath = join(dir, hot,);
  const idxPath = join(dir, sidecarFilename(hot,),);
  let offset = 0;
  try {
    offset = fs.statSync(hotPath,).size;
  } catch { /* fresh hot file starts at 0 */ }

  fs.appendFileSync(hotPath, line, "utf8",);
  // ponytail: sidecar is advisory and best-effort; a torn entry makes the
  // reader fall back to its bounded tail scan (parseExecIndex rejects drift).
  try {
    fs.appendFileSync(idxPath, formatIndexEntry(offset, Buffer.byteLength(line, "utf8",),), "ascii",);
  } catch { /* sidecar failure never fails the append */ }

  if (sealBytes <= 0 || fs.statSync(hotPath,).size < sealBytes) {
    return { hotPath, idxPath, rotated: false, };
  }

  return sealHot(dir, kind, hot, manifest,);
}

/**
 * Seal the hot file into an immutable gzip shard + sidecar and publish a
 * fresh manifest + fresh hot file. Source is removed only after the manifest
 * is published and verified; any earlier failure leaves it intact.
 * @throws {Error} When the hot file changed during snapshot or publish failed
 */
export function sealHot(
  dir: string,
  kind: RotationKind,
  hot: string,
  manifest: RotationManifest | null,
): AppendResult {
  const hotPath = join(dir, hot,);
  const snapshot = fs.readFileSync(hotPath,);
  if (snapshot.length === 0 || fs.statSync(hotPath,).size !== snapshot.length) {
    throw new Error(`hot log ${hotPath} changed during seal snapshot`,);
  }

  const seq = manifest?.shards.length ?? 0;
  const tag = `${Date.now().toString(36,)}-${process.pid.toString(36,)}-${seq.toString(36,)}`;
  const base = `${kind}-${tag}`;
  const gz = `${base}.jsonl.gz`;
  const idx = `${base}.idx`;
  const newHot = `${kind}-hot-${tag}.jsonl`;
  const lines = snapshot.toString("utf8",).split("\n",).filter((s,) => s.trim().length > 0).length;

  // Fresh names: never overwrite an open file (Windows EPERM/EBUSY).
  writeFresh(dir, gz, gzipSync(snapshot,),);
  writeFresh(dir, idx, buildShardSidecar(snapshot,),);
  writeFresh(dir, newHot, Buffer.alloc(0,),);
  const newIdx = sidecarFilename(newHot,);
  writeFresh(dir, newIdx, Buffer.alloc(0,),);

  const next: RotationManifest = {
    version: 1,
    kind,
    hot: newHot,
    shards: [...(manifest?.shards ?? []), { gz, idx, bytes: snapshot.length, lines, },],
  };

  writeFresh(dir, manifestFilename(kind,), Buffer.from(`${jsonStringifyOr(next,)}\n`, "utf8",),);
  const published = readRotationManifest(dir, kind,);
  if (published === null || published.hot !== newHot || published.shards.length !== next.shards.length) {
    throw new Error(`rotation manifest ${manifestFilename(kind,)} failed verification`,);
  }

  // Retire only after verified publish; on Windows an open source may refuse
  // unlink — leaving an unreferenced file is safe and collectable.
  for (const stale of [hotPath, join(dir, sidecarFilename(hot,),),]) {
    try {
      fs.unlinkSync(stale,);
    } catch { /* open or already gone */ }
  }

  return { hotPath: join(dir, newHot,), idxPath: join(dir, newIdx,), rotated: true, };
}
