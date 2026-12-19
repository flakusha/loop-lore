#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * lcov.info parsing helpers for the coverage reporter.
 *
 * Records are split on `end_of_record`; each record's SF/LF/LH lines feed
 * both the per-module aggregate and the per-file stat map used by
 * diff-file mode.
 */

import { readFileSync } from "node:fs";
import { moduleName, } from "../source-paths.mjs";

/**
 * Parse an lcov file into its raw records.
 * @param lcovPath
 * @returns {string[]}
 */
export function parseRecords(lcovPath,) {
  const lcov = readFileSync(lcovPath, "utf8",);
  return lcov.split("end_of_record",).filter(Boolean,);
}

/**
 * Aggregate LF/LH per module (top-level dir under any workspace's `src/`;
 * core keeps its flat name, other workspaces are prefixed; top-level files
 * bucket under `(root)`).
 * @param records
 */
export function aggregateModules(records,) {
  const modules = {};

  for (const r of records) {
    const sf = r.match(/SF:(.+)/,)?.[1];

    if (!sf) { continue; }
    const mod = moduleName(sf,);
    const lf = parseInt(r.match(/LF:(\d+)/,)?.[1] || "0", 10,);

    const lh = parseInt(r.match(/LH:(\d+)/,)?.[1] || "0", 10,);

    modules[mod] = modules[mod] || { lf: 0, lh: 0, };
    modules[mod].lf += lf;
    modules[mod].lh += lh;
  }

  return modules;
}

/**
 * Per-file LF/LH map keyed by the lcov SF path (diff-file mode).
 *
 * `bun test --parallel --isolate` appends one record per worker process for
 * the same SF, so a last-record-wins map reports whichever process happened
 * to write last - a partial view that sinks a file below its floor even
 * though the union of all processes clears it. Union the DA hits per line
 * (max across records) and keep the widest LF seen.
 * @param records
 * @returns {Record<string, { lf: number; lh: number }>}
 */
export function perFileStats(records,) {
  const merged = new Map();
  for (const r of records) {
    const sf = r.match(/SF:(.+)/,)?.[1];

    if (!sf) { continue; }
    const entry = merged.get(sf,) ?? { lf: 0, lh: 0, hits: new Map(), };
    merged.set(sf, entry,);
    entry.lf = Math.max(entry.lf, parseInt(r.match(/LF:(\d+)/,)?.[1] || "0", 10,),);
    entry.lh = Math.max(entry.lh, parseInt(r.match(/LH:(\d+)/,)?.[1] || "0", 10,),);
    for (const [, line, hits,] of r.matchAll(/DA:(\d+),(\d+)/g,)) {
      entry.hits.set(line, Math.max(entry.hits.get(line,) ?? 0, parseInt(hits, 10,)),);
    }
  }
  const perFile = {};
  for (const [sf, { lf, lh, hits },] of merged) {
    perFile[sf] = hits.size > 0
      ? { lf, lh: [...hits.values(),].filter((h,) => h > 0).length, }
      : { lf, lh };
  }
  return perFile;
}
