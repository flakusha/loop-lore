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
import { parseIntOr, } from "../../../src/utils/parse-number.ts";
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
 * Module bucket for one SF path. Package files bucket per package as
 * `<pkg>:<top-level dir under that package src>` (top-level files under
 * `<pkg>:(root)`), so a package module can never merge into a same-named
 * src bucket: `packages/core/src/config` is not `src/config`, and a
 * package root file is not the src `(root)` bucket. The `(?:^|/)` anchor
 * also catches `./packages/...` spellings. Non-package paths keep the
 * shared `moduleName` bucketing (src top-level dir, `(root)`, ...).
 * @param sf
 * @returns {string}
 */
function moduleBucket(sf,) {
  const norm = sf.trim().replace(/\\/g, "/",);
  const pkg = norm.match(/(?:^|\/)packages\/([^/]+)\/src\/(.*)$/,);
  if (pkg) {
    const seg = pkg[2].split("/",)[0];
    const base = !seg || seg.includes(".",) ? "(root)" : seg;
    return `${pkg[1]}:${base}`;
  }
  return moduleName(norm,);
}

/**
 * Aggregate LF/LH per module (see moduleBucket: src files bucket by their
 * top-level dir, package files by `<pkg>:<dir>`; top-level files bucket
 * under `(root)` / `<pkg>:(root)`).
 * @param records
 */
export function aggregateModules(records,) {
  /** @type {Record<string, { lf: number; lh: number }>} */
  const modules = {};

  for (const r of records) {
    const sf = r.match(/SF:(.+)/,)?.[1];

    if (!sf) { continue; }
    const mod = moduleBucket(sf,);
    const lf = parseIntOr(r.match(/LF:(\d+)/,)?.[1] || "0", 0,);

    const lh = parseIntOr(r.match(/LH:(\d+)/,)?.[1] || "0", 0,);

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
    entry.lf = Math.max(entry.lf, parseIntOr(r.match(/LF:(\d+)/,)?.[1] || "0", 0,),);
    entry.lh = Math.max(entry.lh, parseIntOr(r.match(/LH:(\d+)/,)?.[1] || "0", 0,),);
    for (const [, line, hits,] of r.matchAll(/DA:(\d+),(\d+)/g,)) {
      entry.hits.set(line, Math.max(entry.hits.get(line,) ?? 0, parseIntOr(hits, 0,)),);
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
