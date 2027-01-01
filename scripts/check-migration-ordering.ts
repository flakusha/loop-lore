#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * check-migration-ordering.ts — Gate that enforces:
 *   1. Every migration file at the loader scope matches `NNN_name.ts`
 *      (3-digit numeric prefix). Stray .ts (README siblings, helpers,
 *      tests) get flagged.
 *   2. Numeric prefixes are unique within the loader scope
 *      (src/db/migrations/) — the directory the production loader scans.
 *      Duplicate prefixes were the original ticket's failure mode
 *      (041a_/041b_ etc. ordered alphabetically rather than by author intent).
 *
 * Load order is NOT a filesystem-order invariant: src/db/migrate.ts sorts
 * its readdir snapshot with compareMigrationNames, so ordering is identical
 * on dev and in fresh worktrees. The comparator is tested directly in
 * check-migration-ordering.test.ts; this gate covers only what a sort cannot
 * fix — stray files and ambiguous prefixes.
 *
 * The S2 baseline holds 001_core.ts through 014_support_singletons.ts plus
 * later NNN_*.ts appends; no parts/ subdirectory exists.
 *
 * BUG-migration-ordering-ambiguous-via-localecompare-duplicate-num.
 *
 * Wired into scripts/check-parallel.mjs as the `migrations - ordering` gate.
 *
 * Run: `bun run scripts/check-migration-ordering.ts`
 * Exit: 0 = clean, 1 = findings printed.
 */
import { readdirSync, } from "node:fs";
import path from "node:path";
import { fileURLToPath, } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url,),);
const ROOT = path.resolve(__dirname, "..",);
const MIGRATIONS_ROOT = path.join(ROOT, "src/db/migrations",);

const FILENAME = /^(\d{3})_(.+)\.ts$/;

interface FileRow {
  readonly name: string;
  readonly prefix: string;
  readonly relDir: string;
}

/** Next free numeric prefix after the largest occupied slot (001 when none). */
export const nextFreePrefix = (prefixes: readonly number[],): number =>
  prefixes.reduce((max, p,) => Math.max(max, p,), 0,) + 1;

/** Prefixes missing between 1 and the largest occupied slot (gapless rule). */
export const missingPrefixes = (prefixes: readonly number[],): number[] => {
  const present = new Set(prefixes,);
  const max = prefixes.reduce((m, p,) => Math.max(m, p,), 0,);
  const missing: number[] = [];
  for (let i = 1; i <= max; i++) { if (!present.has(i,)) { missing.push(i,); } }
  return missing;
};

const LOADER_SCOPE: ReadonlyArray<{ abs: string; relDir: string }> = [
  { abs: MIGRATIONS_ROOT, relDir: "src/db/migrations", },
];

interface ScopeReport {
  readonly collected: FileRow[];
  readonly stray: string[];
}

const scanScope = (scope: ReadonlyArray<{ abs: string; relDir: string }>,): ScopeReport => {
  const collected: FileRow[] = [];
  const stray: string[] = [];
  for (const { abs, relDir, } of scope) {
    let entries: string[];
    try {
      entries = readdirSync(abs,);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.endsWith(".ts",)) { continue; }
      // Static loader registry (bundle-safe imports): not a migration file,
      // and the runtime loader no longer discovers files by directory scan.
      if (entry === "registry.ts") { continue; }
      const m = entry.match(FILENAME,);
      if (m) { collected.push({ name: entry, prefix: m[1]!, relDir, },); }
      else { stray.push(path.join(relDir, entry,),); }
    }
  }
  return { collected, stray, };
};

const loaderReport = scanScope(LOADER_SCOPE,);

let failed = false;
const fail = (msg: string,): void => {
  console.error(`  X ${msg}`,);
  failed = true;
};
const ok = (msg: string,): void => {
  console.log(`  ok ${msg}`,);
};
console.log("Migration ordering gate",);
console.log(
  `  loader scope: ${loaderReport.collected.length} files`,
);

if (loaderReport.stray.length === 0) {
  ok("no stray .ts files in src/db/migrations",);
} else {
  fail(`stray .ts files (would be filtered at runtime — remove or rename):`,);
  for (const s of loaderReport.stray) { console.error(`      ${s}`,); }
}

const groupByPrefix = (rows: readonly FileRow[],): Record<string, FileRow[]> => {
  const grouped: Record<string, FileRow[]> = {};
  for (const f of rows) {
    grouped[f.prefix] ??= [];
    grouped[f.prefix].push(f,);
  }
  return grouped;
};

const loaderPrefixes = loaderReport.collected.map((f,) => Number(f.prefix,));
const loaderCollisions = Object.entries(groupByPrefix(loaderReport.collected,),)
  .filter(([, files,],) => files.length > 1);
if (loaderCollisions.length === 0) {
  ok(
    `loader scope: unique prefixes (${
      Object.keys(groupByPrefix(loaderReport.collected,),).length
    } prefixes across ${loaderReport.collected.length} files)`,
  );
} else {
  fail(`loader scope: duplicate numeric prefixes (${loaderCollisions.length}):`,);
  for (const [prefix, files,] of loaderCollisions) {
    console.error(`      prefix ${prefix}:`,);
    for (const f of files) { console.error(`        - ${path.join(f.relDir, f.name,)}`,); }
  }
  const slot = String(nextFreePrefix(loaderPrefixes,),).padStart(3, "0",);
  console.error(
    `      renumber the later-landing branch's colliding migration(s) to the next free prefix ${slot}`,
    `(preserve order; update the filename, header comment, and registry.ts)`,
  );
}

const missing = missingPrefixes(loaderPrefixes,);
if (missing.length > 0) {
  fail(`loader scope: numeric prefix gaps (${missing.length}): ${missing.join(", ",)}`,);
} else if (loaderPrefixes.length > 0) {
  ok(`loader scope: prefixes are gapless from 001`,);
}
console.log(`  next free prefix: ${String(nextFreePrefix(loaderPrefixes,),).padStart(3, "0",)}`,);

if (import.meta.main) {
  if (failed) {
    console.error("\nMigration ordering gate FAILED.",);
    process.exit(1,);
  }
  console.log("\nMigration ordering gate PASSED.",);
}
