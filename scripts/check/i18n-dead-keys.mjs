#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * i18n dead-key gate — finds en.json keys that are provably unreferenced in
 * src/ and packages/ source. Namespace-aware: dynamic key prefixes (template-
 * constructed keys) are explicitly allowlisted so they are never false-positives.
 *
 * Baseline: known-unreferenced keys (legacy debt) live in
 * scripts/check/i18n-dead-keys-baseline.json. The gate fails only on NEW dead
 * keys (unreferenced, not dynamic-allowlisted, not in baseline). This catches
 * regressions without mass-deleting existing dead keys (F-13 deferred).
 *
 * Usage:
 *   bun run scripts/check/i18n-dead-keys.mjs                   # check
 *   bun run scripts/check/i18n-dead-keys.mjs --write-baseline  # refresh baseline
 */
import { existsSync, readdirSync, readFileSync, writeFileSync, } from "node:fs";
import { join, relative, } from "node:path";

const PROJECT_ROOT = import.meta.dir.replace(/\/scripts\/check$/, "",);
const SRC_DIR = join(PROJECT_ROOT, "src",);
const PACKAGES_DIR = join(PROJECT_ROOT, "packages",);
const EN_JSON = join(PROJECT_ROOT, "src", "public", "locales", "en.json",);
const BASELINE_PATH = join(import.meta.dir, "i18n-dead-keys-baseline.json",);

/**
 * Dynamic key prefixes/namespaces. Keys matching these are referenced by
 * runtime template construction (not as a full static literal), so a literal
 * scan cannot see them. Each entry is a proven pattern with a source pointer.
 */
export const DYNAMIC_PREFIXES = [
  "commands.", // registry builds `commands.${name}` (src/assistant/commands/registry.ts)
  "frontend.keynav.actions.", // t(`frontend.keynav.actions.${action}`) (settings/keynav.ts, keynav-help.ts)
  "frontend.keynav.editor.", // t(`frontend.keynav.editor.${reason}`) (settings/keynav.ts)
  "harness.usage.", // t(`harness.usage.${value}`) (admin-harness-profile-crud.ts)
  "harness.projects.", // t('harness.projects.*') literals in admin-harness-panel.html templates (gate literal scan covers .ts sources)
  "characterSources.health.", // t(`characterSources.health.${health}`) (character-sources.ts)
  "worlds.license.useFlags.", // t(`worlds.license.useFlags.${flag}`) (world-license.ts)
  "effects.conditions.", // t(`effects.conditions.${key}`) (effects/overlays.ts)
  "worlds.wizardStep", // t(`worlds.wizardStep${Cap(id)}`) (world-create-wizard.ts), no trailing dot
];

/** @param key {string}
 *  @returns {boolean} */
export function isDynamicKey(key,) {
  return DYNAMIC_PREFIXES.some((prefix,) => key.startsWith(prefix,));
}

/** Flatten nested object to dot-notation keys. */
export function flatten(obj, prefix = "",) {
  /** @type {string[]} */
  const result = [];
  for (const [k, v,] of Object.entries(obj,)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v,)) {
      result.push(...flatten(v, key,),);
    } else {
      result.push(key,);
    }
  }
  return result;
}

/** Recursively collect source files (skip tests, like the sibling i18n-keys gate). */
export function collectFiles(dir,) {
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, },)) {
    const full = join(dir, entry.name,);
    if (entry.isDirectory()) {
      if (["node_modules", ".git", "__tests__", "dist", "build", ".tmp",].includes(entry.name,)) { continue; }
      out.push(...collectFiles(full,),);
    } else if (/\.(ts|tsx|js|jsx|mjs|mts|html|svelte|vue)$/.test(entry.name,)) {
      if (/\.test\.(ts|tsx|js|jsx|mts|mjs)$/.test(entry.name,)) { continue; }
      out.push(full,);
    }
  }
  return out;
}

/**
 * Extract static string-literal contents from source text.
 * Captures single/double quoted strings and backtick literals without `${`.
 * @param {string} text
 * @returns {Set<string>}
 */
export function extractStringLiterals(text,) {
  /** @type {Set<string>} */
  const out = new Set();
  let m;
  // double/single quoted
  const quoted = /(["'])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  while ((m = quoted.exec(text,)) !== null) {
    out.add(m[2],);
    // Template attributes wrap inner quoted literals (x-text="... t('key')"),
    // so scan the captured body one level deeper.
    for (const inner of extractStringLiterals(m[2],)) {
      out.add(inner,);
    }
  }
  // straight single/double-quoted literal fallback for prose with apostrophes
  for (
    const quotedSimple of [
      /"((?:\\.|[^"\\])*)"/g,
      /'((?:\\.|[^'\\])*)'/g,
    ]
  ) {
    while ((m = quotedSimple.exec(text,)) !== null) { out.add(m[1],); }
  }
  // backtick literals with no interpolation
  const backtick = /`((?:\\.|[^`$])*)`/g;
  while ((m = backtick.exec(text,)) !== null) {
    out.add(m[1],);
  }
  // t('ns.key') / t("ns.key") calls: robust against quote-pairing drift in
  // template prose (apostrophes) that desyncs the plain literal scanner.
  const tcall = /\bt\(\s*(['"])([\w.-]+)\1\s*[,)]/g;
  while ((m = tcall.exec(text,)) !== null) {
    out.add(m[2],);
  }
  return out;
}

/** @param {string[]} keys
 *  @param {Set<string>} literals
 *  @returns {{referenced: string[], dynamic: string[], dead: string[]}} */
export function classifyKeys(keys, literals,) {
  /** @type {string[]} */
  const referenced = [];
  /** @type {string[]} */
  const dynamic = [];
  /** @type {string[]} */
  const dead = [];
  for (const key of keys) {
    if (literals.has(key,)) {
      referenced.push(key,);
    } else if (isDynamicKey(key,)) {
      dynamic.push(key,);
    } else {
      dead.push(key,);
    }
  }
  return { referenced, dynamic, dead, };
}

/** @param {string} root
 *  @returns {{keys: string[], literals: Set<string>, filesScanned: number}} */
export function scanProject(root,) {
  const en = JSON.parse(readFileSync(join(root, "src", "public", "locales", "en.json",), "utf-8",),);
  const keys = flatten(en,);
  const files = [
    ...collectFiles(join(root, "src",),),
    ...(existsSync(join(root, "packages",),) ? collectFiles(join(root, "packages",),) : []),
  ];
  /** @type {Set<string>} */
  const literals = new Set();
  for (const f of files) {
    const text = readFileSync(f, "utf-8",);
    for (const lit of extractStringLiterals(text,)) { literals.add(lit,); }
  }
  return { keys, literals, filesScanned: files.length, };
}

/** @param {string} baselinePath
 *  @returns {Set<string>} */
export function loadBaseline(baselinePath,) {
  if (!existsSync(baselinePath,)) { return new Set(); }
  try {
    const data = JSON.parse(readFileSync(baselinePath, "utf-8",),);
    if (!Array.isArray(data,)) { return new Set(); }
    return new Set(data.filter((x,) => typeof x === "string"),);
  } catch {
    return new Set();
  }
}

function main() {
  const writeBaseline = process.argv.includes("--write-baseline",);
  const { keys, literals, filesScanned, } = scanProject(PROJECT_ROOT,);
  const { referenced, dynamic, dead, } = classifyKeys(keys, literals,);

  if (writeBaseline) {
    const sorted = [...dead,].sort();
    writeFileSync(BASELINE_PATH, JSON.stringify(sorted, null, 2,) + "\n",);
    console.log(
      `i18n - dead keys: wrote baseline with ${sorted.length} keys to ${relative(PROJECT_ROOT, BASELINE_PATH,)}`,
    );
    console.log(
      `  referenced: ${referenced.length}, dynamic-allowlisted: ${dynamic.length}, dead(baselined): ${dead.length}`,
    );
    return;
  }

  const baseline = loadBaseline(BASELINE_PATH,);
  const fresh = dead.filter((k,) => !baseline.has(k,)).sort();
  const stale = [...baseline,].filter((k,) => !dead.includes(k,)).sort();

  if (fresh.length > 0) {
    console.log(
      `i18n - dead keys: ${fresh.length} NEW unreferenced en.json key(s) (not in baseline, not dynamic-allowlisted):`,
    );
    for (const k of fresh) { console.log(`  ${k}`,); }
    console.log("",);
    console.log(
      "  Fix: reference the key in src/ or packages/, OR add its dynamic prefix to DYNAMIC_PREFIXES in scripts/check/i18n-dead-keys.mjs, OR (last resort) regenerate baseline with --write-baseline after confirming the key is truly dead.",
    );
    console.log(
      `  (referenced=${referenced.length} dynamic=${dynamic.length} known-dead=${
        dead.length - fresh.length
      } files=${filesScanned})`,
    );
    if (stale.length > 0) {
      console.log(
        `  note: ${stale.length} stale baseline entr${
          stale.length === 1 ? "y" : "ies"
        } (now referenced/dynamic) — run --write-baseline to shrink.`,
      );
    }
    process.exit(1,);
  }

  console.log(
    `i18n - dead keys: OK — ${referenced.length} referenced, ${dynamic.length} dynamic-allowlisted, ${dead.length} known-dead (baselined), ${filesScanned} files scanned`,
  );
  if (stale.length > 0) {
    console.log(
      `  note: ${stale.length} stale baseline entr${
        stale.length === 1 ? "y" : "ies"
      } (now referenced/dynamic) — run --write-baseline to shrink.`,
    );
  }
}

if (import.meta.main) { main(); }
