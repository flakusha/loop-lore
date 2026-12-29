// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * scripts/state-growth-report.ts — per-subdirectory footprint of one instance.
 *
 * Read-only measurement of `<instance>/{uploads,harness,spill,logs,backups,assets}`
 * plus `loop-lore.db` and its `-wal`/`-shm` companions. Symlinks and
 * non-readable entries are skipped (never followed, never fatal), missing
 * directories report zero. No DB writes, no migrations, no config changes.
 *
 * An optional byte ceiling (`--max-bytes` or `STATE_GROWTH_MAX_BYTES`) is
 * compared against the summed footprint; operator-held baselines are untouched.
 */

import { accessSync, constants, lstatSync, readdirSync, } from "node:fs";
import { join, } from "node:path";
import { resolveInstanceDir, } from "../packages/core/src/config/state-dir";
import { flag, integer, object, option, optional, runScript, withDefault, } from "../src/cli/parser";
import type { Logger, } from "../src/logger/types";

/** Subdirectories measured under `<instance>/`. */
export const FOOTPRINT_DIRS = [
  "uploads",
  "harness",
  "spill",
  "logs",
  "backups",
  "assets",
] as const;

/** DB files measured at `<instance>/` root. */
const DB_FILES = ["loop-lore.db", "loop-lore.db-wal", "loop-lore.db-shm",] as const;

/** One measured group. */
export interface FootprintGroup {
  name: string;
  bytes: number;
  files: number;
  skipped: number;
}

/** Full footprint report. */
export interface StateFootprintReport {
  instanceDir: string;
  groups: FootprintGroup[];
  totalBytes: number;
  totalFiles: number;
  totalSkipped: number;
  ceilingBytes: number | null;
  overCeiling: boolean;
}

/**
 * True when a path can be stat-ed and read; symlinks and unreadable files are
 * skipped so the report never follows links or crashes on permission errors.
 * @param path - absolute path to check
 * @returns true when the entry is a readable non-symlink
 */
function isReadableEntry(path: string,): boolean {
  try {
    const stat = lstatSync(path,);
    if (stat.isSymbolicLink()) { return false; }
    if (stat.isDirectory()) { return true; }
    accessSync(path, constants.R_OK,);
    return true;
  } catch {
    return false;
  }
}

/**
 * Accumulate bytes and file count under one directory recursively.
 * @param dir - directory to scan (missing or unreadable yields zeros)
 * @param counts - mutable accumulator for this group
 * @returns nothing; mutates `counts`
 */
function walk(dir: string, counts: FootprintGroup,): void {
  let entries: string[];
  try {
    entries = readdirSync(dir,);
  } catch {
    return;
  }
  for (const name of entries) {
    const path = join(dir, name,);
    if (!isReadableEntry(path,)) {
      counts.skipped++;
      continue;
    }
    try {
      const stat = lstatSync(path,);
      if (stat.isDirectory()) {
        walk(path, counts,);
      } else if (stat.isFile()) {
        counts.bytes += stat.size;
        counts.files++;
      } else {
        counts.skipped++;
      }
    } catch {
      counts.skipped++;
    }
  }
}

/** Human-readable byte count, stable layout. */
function fmtBytes(n: number,): string {
  if (n < 1024) { return `${n} B`; }
  const units = ["B", "KiB", "MiB", "GiB", "TiB",] as const;
  let v = n;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v.toFixed(1,)} ${units[u]}`;
}

/**
 * Collect the footprint of one instance dir.
 * @param instanceDir - absolute per-instance state dir
 * @param ceilingBytes - optional byte ceiling for comparison
 * @returns deterministic sorted report; missing dirs contribute zero bytes
 */
export function collectStateFootprint(
  instanceDir: string,
  ceilingBytes: number | null = null,
): StateFootprintReport {
  const groups: FootprintGroup[] = [];
  for (const name of FOOTPRINT_DIRS) {
    const counts: FootprintGroup = { name, bytes: 0, files: 0, skipped: 0, };
    walk(join(instanceDir, name,), counts,);
    groups.push(counts,);
  }
  const db: FootprintGroup = { name: "db", bytes: 0, files: 0, skipped: 0, };
  for (const name of DB_FILES) {
    const path = join(instanceDir, name,);
    if (!isReadableEntry(path,)) { continue; }
    try {
      const stat = lstatSync(path,);
      if (stat.isFile()) {
        db.bytes += stat.size;
        db.files++;
      }
    } catch {
      db.skipped++;
    }
  }
  groups.push(db,);

  const totalBytes = groups.reduce((sum, g,) => sum + g.bytes, 0,);
  const totalFiles = groups.reduce((sum, g,) => sum + g.files, 0,);
  const totalSkipped = groups.reduce((sum, g,) => sum + g.skipped, 0,);
  return {
    instanceDir,
    groups,
    totalBytes,
    totalFiles,
    totalSkipped,
    ceilingBytes,
    overCeiling: ceilingBytes !== null && totalBytes > ceilingBytes,
  };
}

/** Conservative warn-only ceilings (bytes); never used to delete anything. */
export const FOOTPRINT_WARN_BYTES: Readonly<Record<string, number>> = {
  total: 4 * 1024 ** 3,
  uploads: 2 * 1024 ** 3,
  harness: 1 * 1024 ** 3,
  spill: 1 * 1024 ** 3,
  logs: 512 * 1024 ** 2,
  backups: 2 * 1024 ** 3,
  assets: 1 * 1024 ** 3,
  db: 1 * 1024 ** 3,
};

/** Override ceilings for tests and operators; omitted values use FOOTPRINT_WARN_BYTES. */
export interface FootprintWarnCeilings {
  total?: number;
  groups?: Readonly<Record<string, number>>;
}

/**
 * Log warnings for state-footprint ceilings, never throwing or deleting.
 * @param instanceDir - absolute per-instance state dir
 * @param logger - warn-capable logger
 * @param ceilings - optional ceiling overrides (env/operators/tests)
 * @returns the underlying footprint report
 */
export function warnStateFootprint(
  instanceDir: string,
  logger: Pick<Logger, "warn">,
  ceilings: FootprintWarnCeilings = {},
): StateFootprintReport {
  const total = ceilings.total ?? FOOTPRINT_WARN_BYTES.total!;
  const report = collectStateFootprint(instanceDir, total,);
  if (report.overCeiling) {
    logger.warn("state footprint exceeds warning ceiling", {
      module: "cron",
      instanceDir,
      bytes: report.totalBytes,
      ceilingBytes: total,
    },);
  }
  for (const group of report.groups) {
    const ceiling = ceilings.groups?.[group.name] ?? FOOTPRINT_WARN_BYTES[group.name];
    if (ceiling !== undefined && group.bytes > ceiling) {
      logger.warn("state footprint group exceeds warning ceiling", {
        module: "cron",
        instanceDir,
        group: group.name,
        bytes: group.bytes,
        files: group.files,
        ceilingBytes: ceiling,
      },);
    }
  }
  return report;
}

/** Render the fixed-width text report. */
function renderReport(report: StateFootprintReport,): void {
  console.log(`instance: ${report.instanceDir}`,);
  const nameW = Math.max("group".length, ...report.groups.map((g,) => g.name.length),);
  const filesW = Math.max("files".length, ...report.groups.map((g,) => String(g.files,).length),);
  const bytesW = Math.max("bytes".length, ...report.groups.map((g,) => fmtBytes(g.bytes,).length),);
  const header = `${"group".padEnd(nameW,)}  ${"files".padStart(filesW,)}  ${"bytes".padStart(bytesW,)}  skipped`;
  console.log(header,);
  console.log("-".repeat(header.length,),);
  for (const g of report.groups) {
    console.log(
      `${g.name.padEnd(nameW,)}  ${String(g.files,).padStart(filesW,)}  ${
        fmtBytes(g.bytes,).padStart(bytesW,)
      }  ${g.skipped}`,
    );
  }
  console.log(`total: ${fmtBytes(report.totalBytes,)} (${report.totalFiles} files, ${report.totalSkipped} skipped)`,);
  if (report.ceilingBytes !== null) {
    console.log(`ceiling: ${fmtBytes(report.ceilingBytes,)} — ${report.overCeiling ? "OVER" : "ok"}`,);
  }
}

if (import.meta.main) {
  const { json, maxBytes, } = runScript(
    object({
      json: withDefault(flag("--json",), false,),
      maxBytes: optional(option("--max-bytes", integer({ min: 0, },),),),
    },),
    {
      programName: "state-growth-report",
      brief: "Report on-disk footprint of one loop-lore instance state dir.",
      help: "option",
      args: process.argv.slice(2,),
    },
  );
  const ceiling = maxBytes ?? (process.env["STATE_GROWTH_MAX_BYTES"] === undefined
    ? null
    : Number(process.env["STATE_GROWTH_MAX_BYTES"],));
  if (ceiling !== null && (!Number.isSafeInteger(ceiling,) || ceiling < 0)) {
    console.error("ERROR: ceiling must be a non-negative integer",);
    process.exit(1,);
  }
  const report = collectStateFootprint(resolveInstanceDir(process.env,), ceiling,);
  if (json) {
    console.log(JSON.stringify(report, null, 2,),);
  } else {
    renderReport(report,);
  }
}
