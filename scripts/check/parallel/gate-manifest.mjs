#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The check-gate registry as machine-readable JSON, generated from the gate
 * table - the single source of truth. No second hand-maintained gate list:
 * names, commands and posture come from DECLARED_CHECKS (the pristine
 * declared table, immune to gates.mjs assembling run-time commands into
 * the live checks object), ADVISORY_GATES,
 * PROFILE_SKIPPABLE_GATES and DIFF_SCOPE_GATES in gate-table.mjs, and subset
 * membership is parsed from the check:fast / check:default scripts in
 * package.json (the executable subset definitions). Gates the runner builds
 * at RUN time (test chunks, jscpd ratchet, weave - damage scan; gates.mjs)
 * are not declared in the table and are not listed: their commands embed
 * per-run scratch dirs, so a manifest of them could never be deterministic.
 * Table entries whose command is a NOOP_OK placeholder (egui toolchain
 * gates, coverage, e2e baseline) carry command null + runtimeBuilt true:
 * gates.mjs assembles the real command per run.
 *
 * Artifact: gate-manifest.json beside this module (regenerate with
 * --write). The drift test in gate-manifest.test.ts fails when the table
 * or the package.json subsets change without a regen.
 *
 * Query path (the one documented lookup):
 *   bun run scripts/check/parallel/gate-manifest.mjs
 *   bun run scripts/check/parallel/gate-manifest.mjs --gate <name>
 *   bun run scripts/check/parallel/gate-manifest.mjs --subset <fast|default|full>
 *   bun run scripts/check/parallel/gate-manifest.mjs --write
 *   bun run scripts/check/parallel/gate-manifest.mjs --check
 *
 * Subsets: fast = check:fast (quick static feedback for a small change),
 * default = check:default (normal branch verification), full = every gate
 * (pre-finalize). Output is sorted/stable: two runs are byte-identical.
 */

// oxlint-disable-next-line import/no-nodejs-modules
import { readFileSync, writeFileSync, } from "node:fs";
// oxlint-disable-next-line import/no-nodejs-modules
import path from "node:path";
import { NOOP_OK, } from "./context.mjs";
import { ADVISORY_GATES, DECLARED_CHECKS, DIFF_SCOPE_GATES, PROFILE_SKIPPABLE_GATES, } from "./gate-table.mjs";

export const MANIFEST_PATH = path.join(import.meta.dir, "gate-manifest.json",);
export const SUBSETS = ["fast", "default", "full",];
const PACKAGE_JSON_PATH = path.resolve(import.meta.dir, "../../../package.json",);

let cachedSubsets;

/**
 * Parse the gate names a package.json check script passes to a gate flag
 * (comma-separated, quoted). A missing flag is a loud error, never a
 * guessed subset.
 */
function scriptGateList(script, flag,) {
  const marker = `${flag} `;
  const at = script.indexOf(marker,);
  if (at < 0) { throw new Error(`gate-manifest: script has no ${flag} list: ${script}`,); }
  const rest = script.slice(at + marker.length,).trimStart();
  // Gate names contain spaces, so a quoted list ends at its closing quote,
  // not at the first space.
  const code = rest.charCodeAt(0,);
  let text;
  if (code === 39 || code === 34) {
    const end = rest.indexOf(String.fromCharCode(code,), 1,);
    text = rest.slice(1, end,);
  } else {
    text = rest.split(" ", 1,)[0] ?? "";
  }
  return text.split(",",).filter(Boolean,);
}

/** The fast/default subset lists parsed from package.json, cached per process. */
function subsetLists() {
  if (!cachedSubsets) {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON_PATH, "utf8",),);
    const scripts = pkg.scripts ?? {};
    cachedSubsets = {
      defaultSkip: scriptGateList(scripts["check:default"] ?? "", "--skip-gates",),
      fast: scriptGateList(scripts["check:fast"] ?? "", "--gates",),
    };
  }
  return cachedSubsets;
}

/**
 * Build the manifest entries from the live registry.
 * @returns {{ name: string, command: string | null, blocking: boolean, profileSkippable: boolean, runtimeBuilt: boolean, diffScope: string, subsets: string[] }[]}
 */
export function gateManifest() {
  const { defaultSkip, fast, } = subsetLists();
  const fastSet = new Set(fast,), skipSet = new Set(defaultSkip,);
  return Object.keys(DECLARED_CHECKS,)
    .sort()
    .map((name,) => {
      const command = DECLARED_CHECKS[name];
      const runtimeBuilt = command === NOOP_OK;
      const subsets = [];
      if (fastSet.has(name,)) { subsets.push("fast",); }
      if (!skipSet.has(name,)) { subsets.push("default",); }
      subsets.push("full",);
      return {
        blocking: !ADVISORY_GATES.has(name,),
        command: runtimeBuilt ? null : command,
        diffScope: DIFF_SCOPE_GATES[name] ?? "full",
        name,
        profileSkippable: PROFILE_SKIPPABLE_GATES.has(name,),
        runtimeBuilt,
        subsets,
      };
    },);
}

/** The manifest object as printed/written: { generatedFrom, gates }. */
export function buildManifest() {
  return { generatedFrom: "scripts/check/parallel/gate-table.mjs", gates: gateManifest(), };
}

/** The deterministic manifest JSON text (artifact bytes). */
export function manifestJson() {
  return `${JSON.stringify(buildManifest(), null, 2,)}\n`;
}

/** One gate entry by exact name, or undefined. */
export function gateByName(name,) {
  return gateManifest().find((entry,) => entry.name === name);
}

/** Entries in one subset (fast|default|full); throws on an unknown subset. */
export function gatesInSubset(subset,) {
  if (!SUBSETS.includes(subset,)) {
    throw new Error(`gate-manifest: unknown subset ${subset} (want fast|default|full)`,);
  }
  return gateManifest().filter((entry,) => entry.subsets.includes(subset,));
}

function fail(message,) {
  process.stderr.write(`gate-manifest: ${message}\n`,);
  process.exit(1,);
}

if (import.meta.main) {
  const args = process.argv.slice(2,);
  const flagValue = (flag,) => {
    const at = args.indexOf(flag,);
    return at >= 0 ? args[at + 1] : undefined;
  };
  if (args.includes("--write",)) {
    writeFileSync(MANIFEST_PATH, manifestJson(),);
    process.stdout.write(`wrote ${MANIFEST_PATH} (${gateManifest().length} gates)\n`,);
  } else if (args.includes("--check",)) {
    let actual = null;
    try {
      actual = readFileSync(MANIFEST_PATH, "utf8",);
    } catch {
      actual = null;
    }
    if (actual !== manifestJson()) {
      fail(`drift: ${MANIFEST_PATH} is stale; regenerate with --write`,);
    }
    process.stdout.write(`gate-manifest: in sync (${gateManifest().length} gates)\n`,);
  } else if (args.includes("--gate",)) {
    const name = flagValue("--gate",);
    if (!name) { fail("--gate needs a gate name",); }
    const entry = gateByName(name,);
    if (!entry) { fail(`unknown gate: ${name}`,); }
    process.stdout.write(`${JSON.stringify(entry, null, 2,)}\n`,);
  } else if (args.includes("--subset",)) {
    const subset = flagValue("--subset",);
    if (!subset) { fail("--subset needs fast|default|full",); }
    let entries;
    try {
      entries = gatesInSubset(subset,);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error,),);
    }
    process.stdout.write(`${JSON.stringify({ count: entries.length, gates: entries, subset, }, null, 2,)}\n`,);
  } else if (args.length === 0) {
    process.stdout.write(manifestJson(),);
  } else {
    fail("usage: gate-manifest.mjs [--gate <name> | --subset <fast|default|full> | --write | --check]",);
  }
}
