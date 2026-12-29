#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// scripts/check-config-surface-parity.ts — Advisory config-surface parity report
//
// Three hand-maintained lists drift apart over time (plan item P1.4 of
// PLAN-config-surface-schema-export-2026-12-29):
//   (a) top-level Config sections   packages/core/src/config/schema/config.ts
//   (b) loader DOMAINS              packages/core/src/config/load/constants.ts
//   (c) generator DOMAINS map       packages/core/src/config/generate-domain-schemas.ts
// plus (d) per-domain example files configs/config.<domain>.example.{yaml,toml}
//
// Prints one table row per surface name across all five columns, then the
// missing/extra names per column relative to the schema sections. Exit 0 in
// the default advisory mode (report-only); `--strict` exits 1 on any drift.
// No package.json script or gate-table entry is wired yet — advisory first.

import { readdirSync, readFileSync, } from "node:fs";
import { dirname, resolve, } from "node:path";
import { fileURLToPath, } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url,),);
const ROOT = resolve(__dirname, "..",);

const CONFIG_TS = "packages/core/src/config/schema/config.ts";
const GENERATOR_TS = "packages/core/src/config/generate-domain-schemas.ts";
const CONSTANTS_TS = "packages/core/src/config/load/constants.ts";

/** Known name-shape aliases between file-domain names and schema sections. */
const ALIASES: readonly (readonly [string, string,])[] = [
  ["database", "db",], // loader/generator file domain -> schema section
  ["byokey", "byoKey",],
];

export interface ConfigSurfaceInput {
  /** Top-level `Config` interface section names (camelCase). */
  sections: readonly string[];
  /** Loader `DOMAINS` entries (file-domain names). */
  loader: readonly string[];
  /** Generator domain-map keys (file-domain names). */
  generator: readonly string[];
  /** Domains with a `config.<domain>.example.yaml` file. */
  yamlExamples: readonly string[];
  /** Domains with a `config.<domain>.example.toml` file. */
  tomlExamples: readonly string[];
}

export interface ColumnDiff {
  /** Schema sections absent from this column. */
  missing: string[];
  /** Column names that are not schema sections. */
  extra: string[];
}

export interface ConfigSurfaceReport {
  /** Sorted union of all surface names, one row per name. */
  names: string[];
  /** Presence per column, indexed by `names`. */
  rows: Record<
    string,
    { section: boolean; loader: boolean; generator: boolean; yamlExample: boolean; tomlExample: boolean }
  >;
  /** Alias-equivalent matches (e.g. `database` counted as `db`). */
  aliases: string[];
  diffs: { loader: ColumnDiff; generator: ColumnDiff; yamlExample: ColumnDiff; tomlExample: ColumnDiff };
  /** True when any column has missing or extra names. */
  drift: boolean;
}

/**
 * Pure comparison core: fixture lists in, structured diffs out.
 *
 * @param input The four hand-maintained lists plus the schema sections.
 * @returns Presence table and per-column missing/extra relative to sections.
 */
export function collectConfigSurface(input: ConfigSurfaceInput,): ConfigSurfaceReport {
  const columns = {
    section: input.sections,
    loader: input.loader,
    generator: input.generator,
    yamlExample: input.yamlExamples,
    tomlExample: input.tomlExamples,
  };
  const names = [...new Set(Object.values(columns,).flat(),),].sort((a, b,) => a.localeCompare(b,));

  // A column name matches a section either directly or through an alias pair
  // (the alias's file-domain name appearing anywhere in the compared columns).
  const sectionSet = new Set(input.sections,);
  const allColumns = [...input.loader, ...input.generator, ...input.yamlExamples, ...input.tomlExamples,];
  const matchesSection = (name: string,): boolean => {
    if (sectionSet.has(name,)) { return true; }
    const alias = ALIASES.find(([file, section,],) => name === file && sectionSet.has(section,));
    return alias !== undefined && allColumns.includes(alias[0],);
  };
  const columnHasKey = (column: readonly string[], name: string,): boolean => {
    if (column.includes(name,)) { return true; }
    return ALIASES.some(([file, section,],) => column.includes(file,) && name === section);
  };

  const rows: ConfigSurfaceReport["rows"] = {};
  for (const name of names) {
    rows[name] = {
      section: input.sections.includes(name,),
      loader: columnHasKey(input.loader, name,),
      generator: columnHasKey(input.generator, name,),
      yamlExample: columnHasKey(input.yamlExamples, name,),
      tomlExample: columnHasKey(input.tomlExamples, name,),
    };
  }

  const aliasMatches: string[] = [];
  for (const [file, section,] of ALIASES) {
    if (!sectionSet.has(file,) && matchesSection(file,)) {
      aliasMatches.push(`${file} -> ${section}`,);
    }
  }

  const diffs = {
    loader: diffColumn(input.sections, input.loader,),
    generator: diffColumn(input.sections, input.generator,),
    yamlExample: diffColumn(input.sections, input.yamlExamples,),
    tomlExample: diffColumn(input.sections, input.tomlExamples,),
  };
  const drift = Object.values(diffs,).some((d,) => d.missing.length > 0 || d.extra.length > 0);
  return { names, rows, aliases: aliasMatches, diffs, drift, };
}

/**
 * Missing/extra names for one column relative to the schema sections,
 * alias-equivalence aware (e.g. `database` covers the `db` section).
 *
 * @param sections Canonical schema section names.
 * @param column Names present in the compared column.
 * @returns Missing (sections without column coverage) and extra (unrecognized names).
 */
function diffColumn(sections: readonly string[], column: readonly string[],): ColumnDiff {
  const columnSet = new Set(column,);
  const missing = sections.filter((s,) => {
    if (columnSet.has(s,)) { return false; }
    return !ALIASES.some(([file, section,],) => section === s && columnSet.has(file,));
  },);
  const extra = column.filter((c,) =>
    !sections.includes(c,) && !ALIASES.some(([file, section,],) => c === file && sections.includes(section,))
  );
  return { missing, extra, };
}

/** Parse the top-level section names out of the `Config` interface. */
function readSchemaSections(): string[] {
  const text = readFileSync(resolve(ROOT, CONFIG_TS,), "utf8",);
  const body = text.slice(text.indexOf("export interface Config {",),);
  const end = body.indexOf("\n}",);
  const sections: string[] = [];
  for (const match of body.slice(0, end,).matchAll(/^ {2}(\w+)(?:\?)?:/gm,)) {
    sections.push(match[1]!,);
  }
  return sections;
}

/** Parse the loader's `DOMAINS` string-literal entries. */
function readLoaderDomains(): string[] {
  const text = readFileSync(resolve(ROOT, CONSTANTS_TS,), "utf8",);
  const body = text.slice(text.indexOf("export const DOMAINS",),);
  return [...body.matchAll(/^ {2}"(\w+)",$/gm,),].map((m,) => m[1]!);
}

/** Parse the generator's hardcoded domain-map keys. */
function readGeneratorDomains(): string[] {
  const text = readFileSync(resolve(ROOT, GENERATOR_TS,), "utf8",);
  const body = text.slice(text.indexOf("const DOMAINS:",),);
  const domains: string[] = [];
  for (const match of body.matchAll(/^ {2}(\w+): \[/gm,)) {
    domains.push(match[1]!,);
  }
  return domains;
}

/** Read per-domain example domains from `configs/` for one extension set. */
function readExampleDomains(extensions: readonly string[],): string[] {
  const configsDir = resolve(ROOT, "configs",);
  const domains: string[] = [];
  for (const fileName of readdirSync(configsDir,)) {
    const match = fileName.match(/^config\.(.+)\.example\.(yaml|yml|toml)$/,);
    if (match && extensions.includes(match[2]!,)) { domains.push(match[1]!,); }
  }
  return domains.sort((a, b,) => a.localeCompare(b,));
}

/** Gather the live surface lists from the repository sources. */
function loadSurfaceInput(): ConfigSurfaceInput {
  return {
    sections: readSchemaSections(),
    loader: readLoaderDomains(),
    generator: readGeneratorDomains(),
    yamlExamples: readExampleDomains(["yaml", "yml",],),
    tomlExamples: readExampleDomains(["toml",],),
  };
}

const COLUMN_LABELS: {
  key: keyof ConfigSurfaceReport["rows"][string];
  label: string;
  diff: keyof ConfigSurfaceReport["diffs"];
}[] = [
  { key: "section", label: "section", diff: "loader", },
  { key: "loader", label: "loader", diff: "loader", },
  { key: "generator", label: "generator", diff: "generator", },
  { key: "yamlExample", label: "yaml example", diff: "yamlExample", },
  { key: "tomlExample", label: "toml example", diff: "tomlExample", },
];

/**
 * Build the human-readable report lines.
 *
 * @param report Collected surface data.
 * @returns Lines to print.
 */
export function renderReport(report: ConfigSurfaceReport,): string[] {
  const lines: string[] = [];
  const mark = (present: boolean,) => (present ? "yes" : "-");
  lines.push("name".padEnd(18,) + COLUMN_LABELS.map((c,) => c.label.padEnd(14,)).join("",),);
  for (const name of report.names) {
    const row = report.rows[name]!;
    lines.push(name.padEnd(18,) + COLUMN_LABELS.map((c,) => mark(row[c.key],).padEnd(14,)).join("",),);
  }
  for (const alias of report.aliases) {
    lines.push(`note: alias match: ${alias}`,);
  }
  lines.push("",);
  for (const column of COLUMN_LABELS.slice(1,)) {
    const { missing, extra, } = report.diffs[column.diff];
    if (missing.length > 0) {
      lines.push(`${column.label}: missing (schema sections with no entry): ${missing.join(", ",)}`,);
    }
    if (extra.length > 0) {
      lines.push(`${column.label}: extra (no schema section): ${extra.join(", ",)}`,);
    }
  }
  if (!report.drift) {
    lines.push("OK: config surface lists are in parity",);
  } else {
    lines.push("drift detected (advisory; run with --strict to fail)",);
  }
  return lines;
}

if (import.meta.main) {
  const strict = process.argv.includes("--strict",);
  const report = collectConfigSurface(loadSurfaceInput(),);
  for (const line of renderReport(report,)) {
    console.log(line,);
  }
  if (strict && report.drift) {
    process.exitCode = 1;
  }
}
