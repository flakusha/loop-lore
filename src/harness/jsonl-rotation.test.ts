// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Lossless shard rotation tests: seal/rotate, reads across shard boundaries,
 * torn/drifted sidecars, crash/partial publish, empty file, O_EXCL claim,
 * legacy unrotated logs, and reports.jsonl rotation.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { gunzipSync, } from "node:zlib";
import { jsonParseOr, } from "../utils";
import { EXEC_INDEX_ENTRY_BYTES, formatIndexEntry, parseExecIndex, } from "./exec-index";
import { appendExecLog, resetExecLogPath, setExecLogPath, } from "./exec-log";
import {
  appendUnderClaim,
  buildShardSidecar,
  claimFilename,
  DEFAULT_SEAL_BYTES,
  getRotationSealBytes,
  manifestFilename,
  parseRotationManifest,
  readRotationManifest,
  setRotationSealBytes,
  sidecarFilename,
  withRotationClaim,
} from "./jsonl-rotation";
import { readHotLines, readRotatedLines, } from "./jsonl-rotation-read";
import { getRun, listRuns, MAX_LINES, stats, } from "./query";
import type { ToolingReportRow, } from "./reports";
import { REPORTS_SPOOL_FILENAME, resetReportSpoolPath, setReportSpoolPath, writeReportSpool, } from "./reports-spool";
import { type HarnessRunRecord, serializeRun, } from "./types";

const TMP_ROOT = ".tmp/harness-rotation";

/** A run record with every required field defaulted. */
function rec(runId: string, overrides: Partial<HarnessRunRecord> = {},): HarnessRunRecord {
  return {
    runId,
    ts: "2026-10-03T00:00:00Z",
    runMs: 100,
    task: "t",
    taskType: "chat",
    model: "m",
    tools: [],
    toolCount: 0,
    pattern: "",
    patternDetail: "",
    result: "ok",
    error: null,
    toolingGap: null,
    costUsd: 0,
    tokensIn: 0,
    tokensOut: 0,
    branch: null,
    pid: null,
    gitSha: null,
    msg: "x".repeat(120,),
    turnId: null,
    ...overrides,
  };
}

/** One serialized JSONL line with trailing newline. */
function line(record: HarnessRunRecord,): string {
  return `${JSON.stringify(serializeRun(record,),)}\n`;
}

/** A minimal but complete ToolingReportRow. */
function reportRow(i: number,): ToolingReportRow {
  return {
    id: `rep-${i}`,
    ts: "2026-10-03T00:00:00Z",
    source: "harness",
    category: "tooling_failure",
    tool: "exec",
    attempt: 1,
    max_attempts: 3,
    detail: "d".repeat(80,),
    duration_ms: 12,
    profile: "p",
    branch: "main",
    git_sha: "abc",
    instance_id: "alpha",
    dedupe_key: `k-${i}`,
    count: 1,
    last_seen: "2026-10-03T00:00:00Z",
  } as ToolingReportRow;
}

describe("lossless JSONL shard rotation", () => {
  let dir: string;

  beforeEach(() => {
    mkdirSync(TMP_ROOT, { recursive: true, },);
    dir = mkdtempSync(join(TMP_ROOT, "instance-",),);
    setRotationSealBytes(400,);
    setExecLogPath(join(dir, "executions.jsonl",),);
  },);

  afterEach(() => {
    setRotationSealBytes(DEFAULT_SEAL_BYTES,);
    resetExecLogPath();
    resetReportSpoolPath();
    rmSync(dir, { recursive: true, force: true, },);
  },);

  it("seals bounded gzip shards with 0-based sidecars and keeps every record", async () => {
    const total = 12;
    for (let i = 1; i <= total; i++) { appendExecLog(rec(`r${i}`,),); }

    const manifest = readRotationManifest(dir, "executions",);
    expect(manifest,).not.toBeNull();
    expect(manifest!.kind,).toBe("executions",);
    expect(manifest!.shards.length,).toBeGreaterThan(0,);
    expect(existsSync(join(dir, manifest!.hot,),),).toBe(true,);

    let shardLines = 0;
    for (const shard of manifest!.shards) {
      expect(shard.gz.endsWith(".jsonl.gz",),).toBe(true,);
      const content = gunzipSync(readFileSync(join(dir, shard.gz,),),);
      const entries = parseExecIndex(readFileSync(join(dir, shard.idx,),), content.length,);
      expect(entries,).not.toBeNull();
      expect(entries![0]?.offset,).toBe(0,);
      expect(entries!,).toHaveLength(shard.lines,);
      shardLines += entries!.length;
    }

    expect(shardLines,).toBeGreaterThan(0,);

    const hotLines = readFileSync(join(dir, manifest!.hot,), "utf8",)
      .trim().split("\n",).filter((s,) => s.length > 0);

    expect(shardLines + hotLines.length,).toBe(total,);
    expect((await listRuns({}, 100,)).map((r,) => r.runId),).toEqual(
      Array.from({ length: total, }, (_, i,) => `r${total - i}`,),
    );

    expect((await getRun("r1",))?.runId,).toBe("r1",);
    expect((await stats()).totals.runs,).toBe(total,);
  });

  it("preserves filter semantics and bounded caps across a shard boundary", async () => {
    for (let i = 1; i <= 10; i++) {
      appendExecLog(rec(`r${i}`, {
        taskType: i % 2 === 0 ? "aux" : "chat",
        result: i % 3 === 0 ? "error" : "ok",
        model: i <= 5 ? "old-model" : "new-model",
        turnId: i <= 5 ? "turn-old" : "turn-new",
      },),);
    }

    expect(readRotationManifest(dir, "executions",)!.shards.length,).toBeGreaterThan(0,);

    expect((await listRuns({ model: "old-model", }, 50,)).map((r,) => r.runId),).toEqual(
      ["r5", "r4", "r3", "r2", "r1",],
    );

    expect((await listRuns({ taskType: "aux", result: "error", }, 50,)).map((r,) => r.runId),).toEqual(
      ["r6",],
    );

    expect((await listRuns({ turnId: "turn-old", }, 50,)).map((r,) => r.runId),).toEqual(
      ["r5", "r4", "r3", "r2", "r1",],
    );

    expect(await readRotatedLines(dir, "executions", 3, 4096,),).toHaveLength(3,);
    expect(await readRotatedLines(dir, "executions", MAX_LINES, 4096,),).toHaveLength(10,);
  });

  it("falls back to a bounded tail scan on a torn shard sidecar", async () => {
    for (let i = 1; i <= 10; i++) { appendExecLog(rec(`r${i}`,),); }
    const manifest = readRotationManifest(dir, "executions",)!;
    const idxPath = join(dir, manifest.shards[0]!.idx,);
    const full = readFileSync(idxPath,);
    writeFileSync(idxPath, full.subarray(0, full.length - 3,),);

    expect((await listRuns({}, 50,)).map((r,) => r.runId),).toEqual(
      Array.from({ length: 10, }, (_, i,) => `r${10 - i}`,),
    );

    // windowBytes bounds the fallback on one source, never loading the whole shard.
    expect((await readRotatedLines(dir, "executions", 100, 120,))!.length,).toBeLessThan(10,);
  });

  it("falls back when the hot sidecar drifts behind the log", async () => {
    for (let i = 1; i <= 8; i++) { appendExecLog(rec(`r${i}`,),); }
    const manifest = readRotationManifest(dir, "executions",)!;
    const hotIdx = join(dir, manifest.hot.replace(/\.jsonl$/, ".idx",),);
    const full = readFileSync(hotIdx,);
    // Drop the last entry: parseExecIndex rejects drift -> bounded tail scan.
    writeFileSync(hotIdx, full.subarray(0, full.length - EXEC_INDEX_ENTRY_BYTES,),);
    expect((await listRuns({}, 50,)).map((r,) => r.runId),).toEqual(
      Array.from({ length: 8, }, (_, i,) => `r${8 - i}`,),
    );
  });

  it("rejects a corrupt manifest and survives a crash mid-seal", async () => {
    const logPath = join(dir, "executions.jsonl",);
    const first = line(rec("legacy-1",),);
    writeFileSync(logPath, first,);
    writeFileSync(join(dir, "executions.idx",), formatIndexEntry(0, Buffer.byteLength(first,),),);
    writeFileSync(join(dir, manifestFilename("executions",),), "{ truncated",);
    expect(parseRotationManifest(Buffer.from("{ truncated",), "executions",),).toBeNull();

    appendExecLog(rec("after-crash",),);
    expect((await listRuns({}, 20,)).map((r,) => r.runId),).toEqual(["after-crash", "legacy-1",],);

    // An unreferenced shard from a crashed seal is ignored, never half-indexed.
    writeFileSync(join(dir, "executions-orphan.jsonl.gz",), "not gzip",);
    expect((await listRuns({}, 20,)).map((r,) => r.runId),).toEqual(["after-crash", "legacy-1",],);
  });

  it("never interleaves append and seal under an O_EXCL claim", () => {
    expect(() => withRotationClaim(dir, "executions", () => withRotationClaim(dir, "executions", () => 1,),)).toThrow(
      /claim/,
    );

    writeFileSync(join(dir, claimFilename("executions",),), "2147483647\n",);
    expect(withRotationClaim(dir, "executions", () => 42,),).toBe(42,);

    // An aged empty claim is reclaimed; a manifest hot name without .jsonl is rejected.
    const claimPath = join(dir, claimFilename("executions",),);
    writeFileSync(claimPath, "",);
    const old = new Date(Date.now() - 10_000,);
    utimesSync(claimPath, old, old,);
    expect(withRotationClaim(dir, "executions", () => 43,),).toBe(43,);
    expect(
      parseRotationManifest(
        Buffer.from(JSON.stringify({ version: 1, kind: "executions", hot: "executions.idx", shards: [], },),),
        "executions",
      ),
    ).toBeNull();
  });

  it("returns empty for an empty rotated log and reads a legacy unrotated file", async () => {
    writeFileSync(
      join(dir, manifestFilename("executions",),),
      `${JSON.stringify({ version: 1, kind: "executions", hot: "empty.jsonl", shards: [], },)}\n`,
    );

    writeFileSync(join(dir, "empty.jsonl",), "",);
    expect(await listRuns({}, 10,),).toEqual([],);
    expect((await stats()).totals.runs,).toBe(0,);

    // Legacy unrotated file needs no migration.
    rmSync(join(dir, manifestFilename("executions",),),);
    const logPath = join(dir, "executions.jsonl",);
    writeFileSync(logPath, [line(rec("a",),), line(rec("b",),),].join("",),);
    setExecLogPath(logPath,);
    expect((await listRuns({}, 10,)).map((r,) => r.runId),).toEqual(["b", "a",],);
  });

  it("builds a 0-based sidecar for sealed content", () => {
    const content = Buffer.from(`${line(rec("a",),)}${line(rec("b",),)}`, "utf8",);
    const sidecar = buildShardSidecar(content,);
    expect(sidecar.length,).toBe(2 * EXEC_INDEX_ENTRY_BYTES,);
    const a = Buffer.byteLength(line(rec("a",),),);
    expect(parseExecIndex(sidecar, content.length,),).toEqual([
      { offset: 0, length: a, },
      { offset: a, length: Buffer.byteLength(line(rec("b",),),), },
    ],);
  });

  it("rotates reports.jsonl losslessly without deleting spool lines", async () => {
    setReportSpoolPath(join(dir, REPORTS_SPOOL_FILENAME,),);
    for (let i = 1; i <= 10; i++) { writeReportSpool(reportRow(i,),); }

    const manifest = readRotationManifest(dir, "reports",);
    expect(manifest,).not.toBeNull();
    expect(manifest!.shards.length,).toBeGreaterThan(0,);
    const lines = await readRotatedLines(dir, "reports", 100, 4096,);
    expect(lines,).toHaveLength(10,);
    expect(lines!.map((s,) => jsonParseOr<Record<string, unknown>>(s, {},)["id"]),).toEqual(
      Array.from({ length: 10, }, (_, i,) => `rep-${10 - i}`,),
    );
  });

  it("appends under the claim, seals at the threshold, and exposes threshold/sidecar helpers", () => {
    expect(getRotationSealBytes(),).toBe(400,);
    expect(sidecarFilename("executions-hot-a.jsonl",),).toBe("executions-hot-a.idx",);

    const firstLine = line(rec("r1", { msg: "", },),);
    const first = withRotationClaim(
      dir,
      "executions",
      () => appendUnderClaim(dir, "executions.jsonl", firstLine, "executions",),
    );

    expect(first.rotated,).toBe(false,);
    expect(first.hotPath,).toBe(join(dir, "executions.jsonl",),);
    expect(first.idxPath,).toBe(join(dir, "executions.idx",),);
    expect(readFileSync(first.hotPath, "utf8",),).toBe(firstLine,);
    expect(parseExecIndex(readFileSync(first.idxPath,), Buffer.byteLength(firstLine,),),).toEqual([
      { offset: 0, length: Buffer.byteLength(firstLine,), },
    ],);

    const bigLine = JSON.stringify({ pad: "x".repeat(500,), },) + "\n";
    const sealed = withRotationClaim(
      dir,
      "executions",
      () => appendUnderClaim(dir, "executions.jsonl", bigLine, "executions",),
    );

    expect(sealed.rotated,).toBe(true,);
    expect(sealed.hotPath,).not.toBe(first.hotPath,);
    const manifest = readRotationManifest(dir, "executions",)!;
    expect(manifest.shards,).toHaveLength(1,);
    expect(manifest.shards[0]!.lines,).toBe(2,);
    expect(manifest.hot,).toBe(sealed.hotPath.slice(dir.length + 1,),);
  });

  it("reads newest-first hot lines via the sidecar and falls back to a tail scan", async () => {
    const hotPath = join(dir, "direct.jsonl",);
    const idxPath = sidecarFilename(hotPath,);
    const first = line(rec("r1", { msg: "", },),);
    const second = line(rec("r2", { msg: "", },),);
    const content = Buffer.from(`${first}${second}`, "utf8",);
    writeFileSync(hotPath, content,);
    writeFileSync(idxPath, buildShardSidecar(content,),);

    expect(await readHotLines(hotPath, idxPath, 1, 4096,),).toEqual([second.trim(),],);

    rmSync(idxPath,);
    expect(await readHotLines(hotPath, idxPath, 10, 4096,),).toEqual([
      second.trim(),
      first.trim(),
    ],);

    expect(await readHotLines(join(dir, "missing.jsonl",), idxPath, 10, 4096,),).toEqual([],);
  });
});
