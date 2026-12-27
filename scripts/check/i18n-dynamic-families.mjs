#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { join, } from "node:path";

/**
 * Dynamic i18n key families for the blocking i18n gate
 * (scripts/check/i18n-keys.mjs).
 *
 * The gate's scanner sees a template-literal first argument
 * (`t(\`prefix.${value}\`)`) but cannot know which concrete keys the runtime
 * can produce. Each entry below pins ONE such call-site family: `prefix` is
 * the static text before the interpolation as it appears at the call site,
 * and the concrete keys are ENUMERATED from the source that produces the
 * values wherever a runtime import is possible (same escape hatch as the
 * gate's commands.* registry check: a family whose module cannot load is
 * skipped and reported as a warning, not silently). Families list either
 * `module` + `exportName` (self-maintaining) or `values` (pinned, with the
 * reason in the comment).
 *
 * Every `prefix` mirrors an entry of DYNAMIC_PREFIXES in
 * scripts/check/i18n-dead-keys.mjs (that allowlist only stops the dead-key
 * gate flagging the catalog entries; this table is what proves the concrete
 * keys exist). Families whose sites are variable-indirection
 * (`const key = ...; t(key) // i18n-dynamic-key`) — commands.* (registry
 * check in the gate), harness.projects.*, worlds.license.useFlags.* — have
 * no template-literal call site and therefore no entry here.
 */

/**
 * Per-locale family-key verification mode. "warn" prints locales missing a
 * family key but exits clean — the runtime falls back to English, the same
 * model as scripts/i18n-reconcile.ts; "hard-fail" adds the gaps to the
 * gate's blocking failures; "off" skips the loop. Flip this single constant
 * to change the failure mode.
 */
export const LOCALE_FAMILY_CHECK = "warn";

/**
 * The closed dynamic key families. Provenance for each entry is in the
 * comment above it (file:line of the source constant it mirrors).
 */
export const DYNAMIC_FAMILIES = [
  // src/integrations/harness/provider-tos.ts:48 HARNESS_USAGE_CLASSES —
  // consumed by src/frontend/alpine/admin-harness-profile-crud.ts:55
  // t(`harness.usage.${value}`). Closed runtime union, exported const.
  {
    prefix: "harness.usage.",
    module: "src/integrations/harness/provider-tos.ts",
    exportName: "HARNESS_USAGE_CLASSES",
    map: (v,) => `harness.usage.${v}`,
  },
  // PINNED: CharacterSourceHealth is a type-only union
  // (src/frontend/alpine/character-sources-helpers.ts:15, mirroring
  // src/characters/sources/types.ts:41 SourceHealth) — a `type` alias has
  // no runtime binding, so there is nothing to import. Consumed by
  // src/frontend/alpine/character-sources.ts:246
  // t(`characterSources.health.${health}`).
  {
    prefix: "characterSources.health.",
    values: ["ok", "rate_limited", "blocked", "needs_key",],
    map: (v,) => `characterSources.health.${v}`,
  },
  // PINNED: src/frontend/alpine/world-create-wizard.ts:27 WIZARD_STEPS — the
  // module executes DOM code at import time (document is not defined under
  // the bun gate), so the constant cannot be runtime-imported; mirrored
  // here, drift-guarded by the gate's test. The site capitalizes the first
  // letter (t(`worlds.wizardStep${Cap(id)}...`), world-create-wizard.ts:111).
  {
    prefix: "worlds.wizardStep",
    values: ["basics", "conditions", "locations", "review",],
    map: (v,) => `worlds.wizardStep${v.charAt(0,).toUpperCase()}${v.slice(1,)}`,
  },
  // PINNED: src/frontend/alpine/shortcuts.ts:33-59 DEFAULT_KEYMAP action ids
  // — module-level DOM access blocks a runtime import; mirrored here,
  // drift-guarded by the gate's test. Consumed by the variable-indirection
  // sites src/frontend/alpine/settings/keynav.ts:128 and
  // src/frontend/alpine/keynav-help.ts:220
  // (`frontend.keynav.actions.${action}` behind the i18n-dynamic-key
  // marker); the family is verified here so the marker sites stay covered.
  {
    prefix: "frontend.keynav.actions.",
    values: [
      "toggle-help",
      "goto-chatlist",
      "goto-personas",
      "goto-characters",
      "goto-settings",
      "goto-gallery",
      "goto-home",
      "prev-chat",
      "next-chat",
      "scroll-down",
      "scroll-up",
      "battle-slot-1",
      "battle-slot-2",
      "battle-slot-3",
      "battle-slot-4",
      "battle-slot-5",
      "battle-slot-6",
      "battle-slot-7",
      "battle-slot-8",
      "battle-slot-9",
      "focus-inventory",
      "focus-locations",
      "focus-travel",
    ],
    map: (v,) => `frontend.keynav.actions.${v}`,
  },
  // PINNED: the verdict reasons are string literals inside
  // validateKeymapCombo's body (src/frontend/alpine/shortcuts.ts:116-143 —
  // "invalid", "reserved", "duplicate"); no exported constant exists to
  // import. Rendered through t() in the settings template via keynavError
  // (src/frontend/alpine/settings/keynav.ts:103).
  {
    prefix: "frontend.keynav.editor.",
    values: ["invalid", "reserved", "duplicate",],
    map: (v,) => `frontend.keynav.editor.${v}`,
  },
  // PINNED: src/frontend/effects/overlays.ts:77-86 CONDITION_ICONS key
  // fields — module-level DOM access blocks a runtime import; mirrored
  // here, drift-guarded by the gate's test. Consumed by overlays.ts:103
  // t(`effects.conditions.${entry.key}`). POLICY: plugins may contribute
  // condition keys beyond this registry-owned minimum at runtime (the
  // community plugin surface is allowed to extend the family); the
  // enumerated set is the floor, not a ceiling. No plugin registration
  // point exists yet, so the floor is the whole shipped set today.
  {
    prefix: "effects.conditions.",
    values: ["combat", "danger", "magic", "night", "fire", "romance", "warning", "music",],
    map: (v,) => `effects.conditions.${v}`,
  },
];

/**
 * Enumerate the concrete catalog keys a family can produce. Import-backed
 * families load their source module at gate runtime (PROJECT_ROOT of the
 * running copy — the fixture tests copy the gate into throwaway trees with
 * stub modules); a failure returns null and the caller reports the family
 * as skipped instead of silently dropping coverage.
 * @param family {object} one DYNAMIC_FAMILIES entry
 * @returns {Promise<string[] | null>} keys, or null when unenumerable
 */
async function familyKeys(family,) {
  if (family.values) { return family.values.map(family.map,); }
  try {
    const mod = await import(join(PROJECT_ROOT, family.module,));
    const vals = mod[family.exportName];
    if (!Array.isArray(vals,)) { return null; }
    return vals.map(family.map,);
  } catch {
    return null;
  }
}

const PROJECT_ROOT = import.meta.dir.replace(/\/scripts\/check$/, "",);

/**
 * Enumerate every family's concrete keys.
 * @returns {Promise<{ keys: string[], skipped: string[] }>} the full key
 *   list and the prefixes of families whose module could not be loaded
 */
export async function allFamilyKeys() {
  const keys = [];
  const skipped = [];
  for (const family of DYNAMIC_FAMILIES) {
    const fk = await familyKeys(family,);
    if (fk === null) {
      skipped.push(family.prefix,);
      continue;
    }
    keys.push(...fk,);
  }
  return { keys, skipped, };
}

/**
 * Orchestrate the family check for the gate: enumerate all families, verify
 * the concrete keys against en.json and every other locale catalog, and
 * render the report (missing en keys and REASONLESS-style blocking decided
 * by familyReportLines; skipped families always warn). No-op when the scan
 * found no family-matched template-literal sites.
 * @param familySites {Set<string>} family prefixes seen at call sites
 * @param catalog {Set<string>} flattened en.json keys
 * @param localesDir {string} src/public/locales directory
 * @param flattenFn {(obj: object) => string[]} shared flatten from
 *   i18n-dead-keys.mjs
 * @param listDir {(dir: string) => string[]} directory listing (readdirSync)
 * @param readFileSyncFn {(path: string, enc: string) => string} file reader
 * @returns {Promise<{ lines: string[], blocking: boolean }>}
 */
export async function familyCheckReport(
  familySites,
  catalog,
  localesDir,
  flattenFn,
  listDir,
  readFileSyncFn,
) {
  if (familySites.size === 0) { return { lines: [], blocking: false, }; }
  const { keys, skipped, } = await allFamilyKeys();
  const report = checkFamilyKeys(
    keys,
    catalog,
    localesDir,
    flattenFn,
    listDir,
    readFileSyncFn,
  );
  return familyReportLines({ ...report, skipped, },);
}

// parseTemplateArg / matchFamily live in i18n-template-args.mjs.
/**
 * Verify every enumerated family key against en.json and every other locale
 * catalog.
 * @param keys {string[]} enumerated family keys
 * @param catalog {Set<string>} flattened en.json keys
 * @param localesDir {string} src/public/locales directory
 * @param flattenFn {(obj: object) => string[]} shared flatten from
 *   i18n-dead-keys.mjs
 * @param listDir {(dir: string) => string[]} directory listing (readdirSync)
 * @param readFileSyncFn {(path: string, enc: string) => string} file reader
 * @returns {{ missingEn: string[], missingLocale: { locale: string, keys: string[] }[] }}
 */
export function checkFamilyKeys(keys, catalog, localesDir, flattenFn, listDir, readFileSyncFn,) {
  const missingEn = keys.filter((k,) => !catalog.has(k,));
  const missingLocale = [];
  if (LOCALE_FAMILY_CHECK === "off") { return { missingEn, missingLocale, }; }
  for (const name of listDir(localesDir,)) {
    if (!name.endsWith(".json",) || name === "en.json") { continue; }
    const localeKeys = new Set(
      flattenFn(JSON.parse(readFileSyncFn(`${localesDir}/${name}`, "utf-8",),),),
    );
    const missing = keys.filter((k,) => !localeKeys.has(k,));
    if (missing.length > 0) { missingLocale.push({ locale: name, keys: missing, },); }
  }
  return { missingEn, missingLocale, };
}

/**
 * Render the family report as console lines. Missing en keys always block;
 * per-locale gaps warn (English fallback) or block per LOCALE_FAMILY_CHECK;
 * skipped families always warn (enumeration is the only coverage those
 * template-literal sites get).
 * @returns {{ lines: string[], blocking: boolean }}
 */
export function familyReportLines(report,) {
  const lines = [];
  let blocking = false;
  if (report.missingEn.length > 0) {
    blocking = true;
    lines.push(
      `i18n - keys: ${report.missingEn.length} dynamic family key(s) missing from en.json:`,
    );
    for (const k of [...report.missingEn,].sort()) { lines.push(`  ${k}`,); }
  }
  for (const { locale, keys, } of report.missingLocale) {
    const hard = LOCALE_FAMILY_CHECK === "hard-fail";
    if (hard) { blocking = true; }
    lines.push(
      `i18n - keys: locale ${locale} missing ${keys.length} dynamic family key(s)` +
        (hard ? ":" : " (warning — runtime falls back to English):"),
    );
    for (const k of [...keys,].sort()) { lines.push(`  ${k}`,); }
  }
  for (const prefix of report.skipped ?? []) {
    lines.push(
      `i18n - keys: WARNING dynamic family ${prefix} could not be enumerated ` +
        "(source module failed to load) — its template-literal sites are unchecked",
    );
  }
  return { lines, blocking, };
}
