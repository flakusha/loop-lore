#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Config-surface parity check.
 *
 * Canonical keys come from the shipped config builders: top-level section keys
 * in `buildAdminConfigMenu()` plus the closed user-settings allowlist. Every
 * canonical key must have a committed disposition for web/tui/egui/harness in
 * `config-surface-manifest.json`; manifest rows for keys that no longer exist
 * are stale and fail the same way.
 *
 * No values, secrets, or settings payloads are read — only key names.
 */

import { readFileSync, } from "node:fs";
import { dirname, resolve, } from "node:path";
import { fileURLToPath, } from "node:url";
import { buildAdminConfigMenu, } from "../../packages/core/src/config/sections/menu";
import { SettingsUpdateAllowedKeys, } from "../../src/validation/schemas/settings";

export const SURFACES = ["web", "tui", "egui", "harness",] as const;
export type Surface = (typeof SURFACES)[number];
export type Disposition = "supported" | "read_only" | "local_only" | "not_applicable" | "deferred";
export type ManifestSource = "schema" | "settings" | "local";

export interface SurfaceEntry {
  source: ManifestSource;
  web: Disposition;
  tui: Disposition;
  egui: Disposition;
  harness: Disposition;
  reason?: string;
  owner?: string;
}

export interface ConfigSurfaceManifest {
  version: 1;
  keys: Record<string, SurfaceEntry>;
}

const DISPOSITIONS = new Set<Disposition>([
  "supported",
  "read_only",
  "local_only",
  "not_applicable",
  "deferred",
],);
const RATIONALE_REQUIRED = new Set<Disposition>(["not_applicable", "deferred",],);

/** Canonical keys derived from shipped builders, sorted for stable output. */
export function canonicalConfigKeys(): string[] {
  return [
    ...new Set([
      ...buildAdminConfigMenu().map((section,) => section.key),
      ...SettingsUpdateAllowedKeys,
    ],),
  ].sort();
}

/**
 * @param keys Canonical keys derived from the config builders.
 * @param manifest Committed classification manifest.
 * @returns Actionable problems; empty when the manifest is current.
 */
export function checkConfigSurface(keys: string[], manifest: ConfigSurfaceManifest,): string[] {
  const problems: string[] = [];

  if (manifest.version !== 1) {
    problems.push(`manifest version must be 1, got ${String(manifest.version,)}`,);
    return problems;
  }

  const canonical = new Set(keys,);
  for (const key of keys) {
    if (!manifest.keys[key]) {
      problems.push(`unclassified key: ${key} (add a disposition to config-surface-manifest.json)`,);
    }
  }

  for (const [key, entry,] of Object.entries(manifest.keys,)) {
    if (entry.source !== "local" && !canonical.has(key,)) {
      problems.push(`stale manifest entry: ${key} (key no longer exists)`,);
      continue;
    }
    if (!["schema", "settings", "local",].includes(entry.source,)) {
      problems.push(`${key}: unknown source ${String(entry.source,)}`,);
    }
    for (const surface of SURFACES) {
      const disposition = entry[surface];
      if (!DISPOSITIONS.has(disposition,)) {
        problems.push(`${key}.${surface}: invalid disposition ${String(disposition,)}`,);
      } else if (RATIONALE_REQUIRED.has(disposition,) && (!entry.reason || !entry.owner)) {
        problems.push(`${key}.${surface}: ${disposition} requires a reason and owner`,);
      }
    }
  }

  return problems;
}

/** Load the committed manifest next to this script. */
export function loadManifest(): ConfigSurfaceManifest {
  const here = dirname(fileURLToPath(import.meta.url,),);
  return JSON.parse(readFileSync(resolve(here, "config-surface-manifest.json",), "utf8",),) as ConfigSurfaceManifest;
}

if (import.meta.main) {
  const problems = checkConfigSurface(canonicalConfigKeys(), loadManifest(),);
  if (problems.length > 0) {
    for (const problem of problems) {
      process.stdout.write(`config-surface: ${problem}\n`,);
    }
    process.exit(1,);
  }
  process.stdout.write(`config-surface: ${canonicalConfigKeys().length} keys classified\n`,);
}
