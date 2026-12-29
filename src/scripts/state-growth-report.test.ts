// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Footprint telemetry tests: deterministic aggregation, symlink/non-readable
 * skips, missing dirs, and ceiling comparison. Uses a repo-local `.tmp/`
 * fixture dir — never the real `~/.local/state`.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { collectStateFootprint, FOOTPRINT_DIRS, warnStateFootprint, } from "../../scripts/state-growth-report";

const TMP_ROOT = ".tmp/state-growth-report";

describe("state footprint telemetry", () => {
  let dir: string;

  beforeEach(() => {
    mkdirSync(TMP_ROOT, { recursive: true, },);
    dir = mkdtempSync(join(TMP_ROOT, "instance-",),);
  },);

  afterEach(() => {
    chmodSync(dir, 0o700,);
    rmSync(dir, { recursive: true, force: true, },);
  },);

  it("reports zero bytes and files for a fresh instance with no dirs", () => {
    const report = collectStateFootprint(dir, 1,);
    expect(report.groups.map((g,) => g.name),).toEqual([...FOOTPRINT_DIRS, "db",],);
    expect(report.totalBytes,).toBe(0,);
    expect(report.totalFiles,).toBe(0,);
    expect(report.totalSkipped,).toBe(0,);
    expect(report.overCeiling,).toBe(false,);
  });

  it("aggregates nested subdirectories and DB companions", () => {
    mkdirSync(join(dir, "uploads", "raw",), { recursive: true, },);
    mkdirSync(join(dir, "harness",), { recursive: true, },);
    writeFileSync(join(dir, "uploads", "raw", "a.wav",), "12345",);
    writeFileSync(join(dir, "uploads", "b.txt",), "123",);
    writeFileSync(join(dir, "harness", "executions.jsonl",), "abcdef",);
    writeFileSync(join(dir, "loop-lore.db",), "0123456789",);
    writeFileSync(join(dir, "loop-lore.db-wal",), "xy",);

    const report = collectStateFootprint(dir,);
    const group = (name: string,) => report.groups.find((g,) => g.name === name)!;
    expect(group("uploads",),).toEqual({ name: "uploads", bytes: 8, files: 2, skipped: 0, },);
    expect(group("harness",),).toEqual({ name: "harness", bytes: 6, files: 1, skipped: 0, },);
    expect(group("db",),).toEqual({ name: "db", bytes: 12, files: 2, skipped: 0, },);
    expect(group("spill",),).toEqual({ name: "spill", bytes: 0, files: 0, skipped: 0, },);
    expect(report.totalBytes,).toBe(26,);
    expect(report.totalFiles,).toBe(5,);
  });

  it("skips symlinks and non-readable files without failing", () => {
    mkdirSync(join(dir, "harness",), { recursive: true, },);
    const target = join(dir, "uploads",);
    mkdirSync(target,);
    writeFileSync(join(target, "real.txt",), "1234",);
    writeFileSync(join(dir, "harness", "visible.jsonl",), "123",);
    writeFileSync(join(dir, "harness", "secret.jsonl",), "9999",);
    chmodSync(join(dir, "harness", "secret.jsonl",), 0o000,);
    symlinkSync(target, join(dir, "harness", "link-to-uploads",),);

    const report = collectStateFootprint(dir,);
    const harness = report.groups.find((g,) => g.name === "harness")!;
    expect(harness,).toEqual({ name: "harness", bytes: 3, files: 1, skipped: 2, },);
    expect(report.totalBytes,).toBe(7,);
    expect(report.totalSkipped,).toBe(2,);
  });

  it("compares the summed footprint against an optional ceiling", () => {
    writeFileSync(join(dir, "loop-lore.db",), "1234567890",);
    expect(collectStateFootprint(dir, 10,).overCeiling,).toBe(false,);
    expect(collectStateFootprint(dir, 9,).overCeiling,).toBe(true,);
    expect(collectStateFootprint(dir, null,).ceilingBytes,).toBeNull();
  });

  it("warns on exceeded total and group ceilings without deleting or throwing", () => {
    mkdirSync(join(dir, "harness",), { recursive: true, },);
    writeFileSync(join(dir, "harness", "executions.jsonl",), "12345",);
    writeFileSync(join(dir, "loop-lore.db",), "1234567",);
    const warnings: Array<{ message: string; meta?: Record<string, unknown> }> = [];
    const logger = {
      warn: (message: string, meta?: Record<string, unknown>,) => {
        warnings.push({ message, meta, },);
      },
    };

    const report = warnStateFootprint(dir, logger, { total: 11, groups: { harness: 4, }, },);

    expect(report.overCeiling,).toBe(true,);
    expect(warnings.map((w,) => w.message),).toEqual([
      "state footprint exceeds warning ceiling",
      "state footprint group exceeds warning ceiling",
    ],);

    expect(warnings[1]?.meta?.["group"],).toBe("harness",);
    expect(collectStateFootprint(dir,).totalBytes,).toBe(12,);
  });
});
