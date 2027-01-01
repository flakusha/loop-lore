#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// scripts/check-schemas.ts — Verify generated schemas are up-to-date
//
// Checks:
//   - schemas/loop-lore-config.schema.json (from ConfigSchema.jsonSchema())
//   - schemas/loop-lore-config.toml.schema.json (from the TOML-optimized schema)
//   - ENV_MAP snapshot (from ConfigSchema.envMap())
//   - schemas/config.<domain>.schema.json (from generate-domain-schemas.ts)
//
// Exits non-zero if any generated file is stale (for pre-commit gate).

import { existsSync, readdirSync, readFileSync, writeFileSync, } from "node:fs";
import { dirname, resolve, } from "node:path";
import { fileURLToPath, } from "node:url";
import { buildDomainSchemas, } from "../packages/core/src/config/generate-domain-schemas";
import { envJsonSchema, envMap, jsonSchema, } from "../src/config/schema-class";
import { tomlSchema, } from "../src/config/toml-schema";
import { safeJsonStringify, } from "../src/utils";

const __dirname = dirname(fileURLToPath(import.meta.url,),);
const ROOT = resolve(__dirname, "..",);

export interface SchemaCheckReport {
  lines: string[];
  staleFiles: string[];
  /** Stale or missing domain schemas. `schemas:check:fix` does not regenerate these. */
  staleDomains: string[];
}

function toJson(value: unknown,): string {
  const result = safeJsonStringify(value, 2,);
  return result.ok ? result.value : "{}";
}

/**
 * Check every generated schema in a directory against its generator.
 * Missing files are regenerated and reported stale, as in the legacy gate.
 *
 * @param schemasDir Directory holding the generated schemas.
 * @returns Lines to print plus the stale or missing file names.
 */
export function checkSchemas(schemasDir: string,): SchemaCheckReport {
  const report: SchemaCheckReport = { lines: [], staleFiles: [], staleDomains: [], };

  function checkFile(fileName: string, content: string, label: string,): void {
    const path = resolve(schemasDir, fileName,);

    if (!existsSync(path,)) {
      report.lines.push(`warn: ${label} does not exist - regenerating`,);
      writeFileSync(path, content,);
      report.staleFiles.push(fileName,);
      return;
    }

    const existing = readFileSync(path, "utf8",);
    if (existing.trimEnd() !== content.trimEnd()) {
      report.lines.push(`FAIL: ${label} is STALE - needs regeneration`,);
      report.staleFiles.push(fileName,);
    } else {
      report.lines.push(`OK: ${label} is up-to-date`,);
    }
  }

  // Domain schemas are compared against the generator output. The check never
  // writes to the file it inspects: a missing or stale domain schema fails
  // with the regeneration command instead of being repaired in place.
  function checkDomainFile(fileName: string, content: string,): void {
    const path = resolve(schemasDir, fileName,);
    const label = `schemas/${fileName}`;
    const hint = "run `bun run schemas:check:fix` (or `bun run config:generate-domain-schemas`)";

    if (!existsSync(path,)) {
      report.lines.push(`FAIL: ${label} is MISSING - needs regeneration (${hint})`,);
      report.staleFiles.push(fileName,);
      report.staleDomains.push(fileName,);
      return;
    }

    const existing = readFileSync(path, "utf8",);
    if (existing.trimEnd() !== content.trimEnd()) {
      report.lines.push(`FAIL: ${label} is STALE - needs regeneration (${hint})`,);
      report.staleFiles.push(fileName,);
      report.staleDomains.push(fileName,);
    } else {
      report.lines.push(`OK: ${label} is up-to-date`,);
    }
  }

  // Existing JSON/env/TOML checks.
  checkFile("loop-lore-config.schema.json", toJson(jsonSchema(),), "JSON Schema",);
  checkFile("env-map.snapshot.json", toJson(envMap(),), "ENV_MAP snapshot",);
  checkFile("env.schema.json", toJson(envJsonSchema(),), "env schema",);
  checkFile("loop-lore-config.toml.schema.json", toJson(tomlSchema(),), "TOML JSON Schema",);

  // Domain schemas are checked against the generator's own output.
  const expectedDomains = buildDomainSchemas();
  for (const [fileName, content,] of expectedDomains) {
    checkDomainFile(fileName, content,);
  }

  // A config.* file with no DOMAINS entry is an orphan: it will never be
  // refreshed by the generator, which is how the generation schema went stale.
  for (const fileName of readdirSync(schemasDir,)) {
    if (/^config\..*\.schema\.json$/.test(fileName,) && !expectedDomains.has(fileName,)) {
      report.lines.push(
        `FAIL: schemas/${fileName} has no generator entry - add it to DOMAINS in packages/core/src/config/generate-domain-schemas.ts and run \`bun run config:generate-domain-schemas\``,
      );
      report.staleFiles.push(fileName,);
      report.staleDomains.push(fileName,);
    }
  }

  return report;
}

if (import.meta.main) {
  const report = checkSchemas(resolve(ROOT, "schemas",),);
  for (const line of report.lines) {
    console.log(line,);
  }

  if (report.staleFiles.length > 0) {
    const commands: string[] = [];
    if (report.staleFiles.length > report.staleDomains.length) {
      commands.push("bun run schemas:check:fix",);
    }
    if (report.staleDomains.length > 0) {
      commands.push("bun run config:generate-domain-schemas",);
    }
    console.log(`\nRegenerate with: ${commands.join(", ",)}`,);
    process.exit(1,);
  }

  console.log("\nAll schemas up-to-date.",);
}
