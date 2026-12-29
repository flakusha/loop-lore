// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Maintenance tests: scheduled idle seal of a non-empty hot tail and bounded
 * sweeping of unreferenced crash/EBUSY artifacts, plus manifest protection.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { formatIndexEntry, } from "./exec-index";
import {
  DEFAULT_SEAL_BYTES,
  manifestFilename,
  readRotationManifest,
  sealHot,
  setRotationSealBytes,
  withRotationClaim,
} from "./jsonl-rotation";
import { sealIdleHot, SWEEP_MAX_FILES, sweepUnreferencedShards, } from "./jsonl-rotation-maintenance";
import { readRotatedLines, } from "./jsonl-rotation-read";

const TMP_ROOT = ".tmp/harness-rotation-maintenance";

/** JSONL lines with trailing newlines for the given run ids. */
function lines(...ids: string[]): string[] {
  return ids.map((id,) => `${JSON.stringify({ runId: id, },)}\n`);
}

/** Build a 33 B-per-line sidecar for the given lines from offset 0. */
function sidecar(contents: string[],): Buffer {
  let offset = 0;
  const parts: string[] = [];
  for (const line of contents) {
    const length = Buffer.byteLength(line, "utf8",);
    parts.push(formatIndexEntry(offset, length,),);
    offset += length;
  }

  return Buffer.from(parts.join("",), "ascii",);
}

describe("JSONL rotation maintenance", () => {
  let dir: string;

  beforeEach(() => {
    mkdirSync(TMP_ROOT, { recursive: true, },);
    dir = mkdtempSync(join(TMP_ROOT, "instance-",),);
    setRotationSealBytes(0,);
  },);

  afterEach(() => {
    setRotationSealBytes(DEFAULT_SEAL_BYTES,);
    rmSync(dir, { recursive: true, force: true, },);
  },);

  it("seals a non-empty hot tail on idle schedule and skips empty or missing dirs", async () => {
    const missing = join(dir, "missing",);
    expect(sealIdleHot(missing, "executions.jsonl", "executions",),).toBe(false,);
    expect(existsSync(missing,),).toBe(false,);

    const hot = join(dir, "executions.jsonl",);
    writeFileSync(hot, "",);
    expect(sealIdleHot(dir, "executions.jsonl", "executions",),).toBe(false,);
    expect(readRotationManifest(dir, "executions",),).toBeNull();

    const contents = lines("a", "b",);
    writeFileSync(hot, contents.join("",),);
    writeFileSync(join(dir, "executions.idx",), sidecar(contents,),);
    expect(sealIdleHot(dir, "executions.jsonl", "executions",),).toBe(true,);
    const manifest = readRotationManifest(dir, "executions",);
    expect(manifest?.shards,).toHaveLength(1,);
    expect(existsSync(hot,),).toBe(false,);
    expect(await readRotatedLines(dir, "executions", 10, 4096,),).toEqual(['{"runId":"b"}', '{"runId":"a"}',],);

    // Fresh hot is empty: a second idle pass is a no-op; content added later seals again.
    expect(sealIdleHot(dir, "executions.jsonl", "executions",),).toBe(false,);
    writeFileSync(join(dir, manifest!.hot,), lines("c",).join("",),);
    expect(sealIdleHot(dir, "executions.jsonl", "executions",),).toBe(true,);
    expect(readRotationManifest(dir, "executions",)?.shards,).toHaveLength(2,);
    expect((await readRotatedLines(dir, "executions", 10, 4096,))?.length,).toBe(3,);
  });

  it("seals under an explicit claim and keeps records readable", async () => {
    const contents = lines("x", "y",);
    writeFileSync(join(dir, "executions.jsonl",), contents.join("",),);
    writeFileSync(join(dir, "executions.idx",), sidecar(contents,),);
    const result = withRotationClaim(dir, "executions", () => sealHot(dir, "executions", "executions.jsonl", null,),);
    expect(result.rotated,).toBe(true,);
    expect(await readRotatedLines(dir, "executions", 10, 4096,),).toHaveLength(2,);
  });

  it("sweeps crash-mid-seal artifacts without a manifest while keeping the legacy hot log", async () => {
    const hot = join(dir, "executions.jsonl",);
    writeFileSync(hot, lines("legacy",).join("",),);
    writeFileSync(join(dir, "executions.idx",), sidecar(lines("legacy",),),);
    writeFileSync(join(dir, "executions-orphan.jsonl.gz",), "not gzip",);
    writeFileSync(join(dir, "executions-orphan.idx",), "",);
    writeFileSync(join(dir, "executions-orphan.jsonl.gz.tmp-42",), "partial",);
    writeFileSync(join(dir, "reports-orphan.jsonl.gz",), "other kind",);
    writeFileSync(join(dir, "notes.txt",), "unrelated",);

    const result = sweepUnreferencedShards(dir, "executions",);
    expect(result.skipped,).toBeNull();
    expect(result.removed.sort(),).toEqual([
      "executions-orphan.idx",
      "executions-orphan.jsonl.gz",
      "executions-orphan.jsonl.gz.tmp-42",
    ],);

    expect(existsSync(hot,),).toBe(true,);
    expect(existsSync(join(dir, "executions.idx",),),).toBe(true,);
    expect(existsSync(join(dir, "reports-orphan.jsonl.gz",),),).toBe(true,);
    expect(existsSync(join(dir, "notes.txt",),),).toBe(true,);
    expect(await readRotatedLines(dir, "executions", 10, 4096,),).toBeNull();
  });

  it("skips the sweep when the manifest is unreadable", () => {
    writeFileSync(join(dir, manifestFilename("executions",),), "{ truncated",);
    writeFileSync(join(dir, "executions-orphan.jsonl.gz",), "not gzip",);
    const result = sweepUnreferencedShards(dir, "executions",);
    expect(result.skipped,).toBe("invalid-manifest",);
    expect(result.removed,).toEqual([],);
    expect(existsSync(join(dir, "executions-orphan.jsonl.gz",),),).toBe(true,);
  });

  it("sweeps stale legacy hot and unreferenced shards after a manifest exists", async () => {
    const contents = lines("a", "b",);
    const hot = join(dir, "executions.jsonl",);
    writeFileSync(hot, contents.join("",),);
    writeFileSync(join(dir, "executions.idx",), sidecar(contents,),);
    expect(sealIdleHot(dir, "executions.jsonl", "executions",),).toBe(true,);
    const manifest = readRotationManifest(dir, "executions",)!;

    // Simulate a Windows EBUSY retire and a crashed partial publish.
    writeFileSync(hot, contents.join("",),);
    writeFileSync(join(dir, "executions.idx",), sidecar(contents,),);
    writeFileSync(join(dir, "executions-crash.jsonl.gz",), "not gzip",);
    writeFileSync(join(dir, manifest.hot,), lines("c",).join("",),);

    const result = sweepUnreferencedShards(dir, "executions",);
    expect(result.removed.sort(),).toEqual(["executions-crash.jsonl.gz", "executions.idx", "executions.jsonl",],);
    expect(existsSync(join(dir, manifest.hot,),),).toBe(true,);
    expect(existsSync(join(dir, manifest.shards[0]!.gz,),),).toBe(true,);
    expect(existsSync(join(dir, manifest.shards[0]!.idx,),),).toBe(true,);
    expect(await readRotatedLines(dir, "executions", 10, 4096,),).toHaveLength(3,);
  });

  it("bounds one sweep pass and cleans the remainder on the next pass", () => {
    writeFileSync(join(dir, "executions.jsonl",), lines("legacy",).join("",),);
    for (let i = 0; i <= SWEEP_MAX_FILES; i++) {
      writeFileSync(join(dir, `executions-orphan-${i}.jsonl.gz`,), "not gzip",);
    }

    const first = sweepUnreferencedShards(dir, "executions",);
    expect(first.removed,).toHaveLength(SWEEP_MAX_FILES,);
    const second = sweepUnreferencedShards(dir, "executions",);
    expect(second.removed,).toHaveLength(1,);
    const third = sweepUnreferencedShards(dir, "executions",);
    expect(third.removed,).toEqual([],);

    const missing = join(dir, "absent",);
    const skipped = sweepUnreferencedShards(missing, "executions",);
    expect(skipped,).toEqual({ removed: [], skipped: "missing-dir", },);
    expect(existsSync(missing,),).toBe(false,);
  });
});
