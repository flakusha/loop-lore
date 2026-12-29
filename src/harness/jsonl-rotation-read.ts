// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read side for lossless rotated JSONL logs.
 *
 * Hot tail + sealed gzip shards form one logical append-only log; every query
 * preserves `query.ts` bounds (`MAX_LINES` records, `READ_WINDOW_BYTES`
 * fallback tail scan) and the "reject, never guess" sidecar contract via
 * `parseExecIndex`. No record deletion ever happens on this path.
 */
import fs from "node:fs";
import { readFile, } from "node:fs/promises";
import { join, } from "node:path";
import { gunzipSync, } from "node:zlib";
import { type ExecIndexEntry, parseExecIndex, } from "./exec-index";
import { readRotationManifest, type RotationKind, type RotationShard, sidecarFilename, } from "./jsonl-rotation";

/**
 * Extract up to `maxLines` newest-first JSONL lines from a byte window.
 * Matches `query.ts` legacy semantics: indexed windows start at the
 * MAX_LINES-th record from EOF; fallback windows read the last `windowBytes`
 * from EOF and drop a leading partial line.
 */
function extractLines(
  buf: Buffer,
  fullSize: number,
  indexed: boolean,
  maxLines: number,
  windowBytes: number,
): string[] {
  const lines = buf.toString("utf8",).split("\n",);
  if (!indexed && fullSize > windowBytes) { lines.shift(); }
  const out: string[] = [];
  for (const line of lines) {
    if (line.trim().length === 0) { continue; }
    out.push(line,);
    if (out.length >= maxLines) { break; }
  }

  out.reverse();
  return out;
}

/** @returns newest-first lines from one hot file, using its sidecar if valid */
export async function readHotLines(
  path: string,
  idxPath: string,
  maxLines: number,
  windowBytes: number,
): Promise<string[]> {
  let handle;
  try {
    handle = await fs.promises.open(path, "r",);
  } catch {
    return [];
  }

  try {
    const { size, } = await handle.stat();
    if (size === 0) { return []; }
    let entries: ExecIndexEntry[] | null = null;
    try {
      entries = parseExecIndex(await readFile(idxPath,), size,);
    } catch { /* sidecar is advisory */ }

    const indexed = entries !== null && entries.length > 0;
    const tailStart = size > windowBytes ? size - windowBytes : 0;
    const from = indexed
      ? entries![Math.max(0, entries!.length - maxLines,)]!.offset
      : (tailStart > 0 ? tailStart - 1 : 0);

    const buf = Buffer.alloc(size - from,);
    await handle.read(buf, 0, buf.length, from,);
    return extractLines(buf, size, indexed, maxLines, windowBytes,);
  } catch {
    return [];
  } finally {
    await handle.close().catch(() => {/* noop */},);
  }
}

/** @returns newest-first lines from one sealed gzip shard (sidecar advisory) */
function readShardLines(
  dir: string,
  shard: RotationShard,
  maxLines: number,
  windowBytes: number,
): string[] {
  try {
    const content = gunzipSync(fs.readFileSync(join(dir, shard.gz,),),);
    let entries: ExecIndexEntry[] | null = null;
    try {
      entries = parseExecIndex(fs.readFileSync(join(dir, shard.idx,),), content.length,);
    } catch { /* sidecar is advisory */ }

    const indexed = entries !== null && entries.length > 0;
    const tailStart = content.length > windowBytes ? content.length - windowBytes : 0;
    const from = indexed
      ? entries![Math.max(0, entries!.length - maxLines,)]!.offset
      : (tailStart > 0 ? tailStart - 1 : 0);

    return extractLines(content.subarray(from,), content.length, indexed, maxLines, windowBytes,);
  } catch {
    return [];
  }
}

/**
 * Read the newest-first lines of one logical log across hot tail + all shards.
 * @param dir - harness directory
 * @param kind - log kind
 * @param maxLines - hard ceiling on parsed lines (MAX_LINES)
 * @param windowBytes - fallback tail scan ceiling (READ_WINDOW_BYTES)
 * @returns newest-first JSONL lines, or null when no manifest exists (legacy log)
 */
export async function readRotatedLines(
  dir: string,
  kind: RotationKind,
  maxLines: number,
  windowBytes: number,
): Promise<string[] | null> {
  const manifest = readRotationManifest(dir, kind,);
  if (manifest === null) { return null; }
  const out: string[] = [];
  // Newest source first: fresh hot, then sealed shards newest-to-oldest.
  out.push(
    ...(await readHotLines(
      join(dir, manifest.hot,),
      join(dir, sidecarFilename(manifest.hot,),),
      maxLines,
      windowBytes,
    )).slice(0, maxLines,),
  );

  for (let i = manifest.shards.length - 1; i >= 0 && out.length < maxLines; i--) {
    out.push(
      ...readShardLines(dir, manifest.shards[i]!, maxLines, windowBytes,)
        .slice(0, maxLines - out.length,),
    );
  }

  return out;
}
