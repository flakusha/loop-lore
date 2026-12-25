#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 385

/**
 * Config-surface parity check.
 *
 * Single source of truth: canonical keys and their dispositions are derived
 * from the shipped builders at check time — the admin/user config-menu
 * catalogs, the settings allowlist, the tui/harness schema sections, and the
 * harness admin-settings key constants. The only hand-written rows are the
 * two browser-local keys and the reviewed API-only settings dispositions
 * declared below; no committed per-key snapshot exists to go stale.
 *
 * No values, secrets, or settings payloads are read — only key names.
 */

import { harnessMeta, } from "../../packages/core/src/config/sections/harness";
import {
  buildAdminConfigMenu,
  buildUserConfigMenu,
  type ConfigMenuField,
  type ConfigMenuSection,
} from "../../packages/core/src/config/sections/menu";
import { tuiMeta, } from "../../packages/core/src/config/sections/tui";
import { LOCAL_INFERENCE_OPTIN_KEY, } from "../../src/frontend/alpine/local-inference";
import { EGUI_CONTEXT_KEY, } from "../../src/frontend/egui-bridge";
import {
  HARNESS_SETTINGS_ACKS_KEY,
  HARNESS_SETTINGS_ENABLED_KEY,
} from "../../src/integrations/harness/admin-settings";
import { SettingsUpdateAllowedKeys, } from "../../src/validation/schemas/settings";

export const SURFACES = ["web", "tui", "egui", "harness",] as const;
export type Surface = (typeof SURFACES)[number];
export type Disposition =
  | "supported"
  | "read_only"
  | "local_only"
  | "api_only"
  | "not_applicable"
  | "deferred"
  | "fixed";
export type ConfigKeySource = "schema" | "settings" | "local";

export interface SurfaceEntry {
  source: ConfigKeySource;
  web: Disposition;
  tui: Disposition;
  egui: Disposition;
  harness: Disposition;
  reason?: string;
  owner?: string;
}

export interface ConfigSurfaceTable {
  version: 1;
  keys: Record<string, SurfaceEntry>;
  /** Hardcoded non-config values with a recorded disposition (TASK-tui-hardcoded-keymap-logging-runs-limit). */
  fixed?: readonly FixedConfigValue[];
}

/** A value that is deliberately not a config key, classified in this manifest. */
export interface FixedConfigValue {
  key: string;
  disposition: Disposition;
  reason: string;
  owner: string;
  source: string;
}

/**
 * TUI hardcoded values that stay fixed (no `tui.*` key): the global keymap
 * and boot logger. `tui.harnessRunsLimit` is NOT here — it is a real config
 * key and takes the derived `supported` row in `keys` above.
 */
export const FIXED_TUI_VALUES: readonly FixedConfigValue[] = [
  {
    key: "tui.globalKeybinds",
    disposition: "fixed",
    reason:
      "global scheme (Esc/Ctrl+C/q, F1-F8, ?, b, Ctrl+L, Tab, sidebar arrows) is fixed; a configurable keymap is a ticket non-goal and no UI control exists that could honor it",
    owner: "tui-frontend",
    source: "src/tui/app-keys.ts",
  },
  {
    key: "tui.f4Key",
    disposition: "fixed",
    reason:
      "F4 currently toggles the help overlay in the fixed scheme; the binding is preserved and F4 stays reserved — any repurpose is owned by TASK-harness-topic-tui-surface",
    owner: "tui-frontend",
    source: "src/tui/app-keys.ts",
  },
  {
    key: "tui.logLevel",
    disposition: "fixed",
    reason: "boot logger level is fixed at warn; the TUI log is a diagnostics sink, not an operator-tuned surface",
    owner: "tui-frontend",
    source: "src/tui/app.ts",
  },
  {
    key: "tui.logConsole",
    disposition: "fixed",
    reason: "console transport is fixed off: a console write lands between rendered frames and corrupts the paint",
    owner: "tui-frontend",
    source: "src/tui/app.ts",
  },
  {
    key: "tui.logPath",
    disposition: "not_applicable",
    reason:
      "log path is derived from the instance dir (logs/tui.jsonl), never a config key and never caller- or network-supplied",
    owner: "tui-frontend",
    source: "src/tui/log-path.ts",
  },
];

const DISPOSITIONS = new Set<Disposition>([
  "supported",
  "read_only",
  "local_only",
  "api_only",
  "not_applicable",
  "deferred",
  "fixed",
],);
const RATIONALE_REQUIRED = new Set<Disposition>(["api_only", "not_applicable", "deferred", "fixed",],);
const KEY_SOURCES = new Set<ConfigKeySource>(["schema", "settings", "local",],);

/** Row fields that would smuggle a config VALUE into the manifest; it stores key paths and classifications only. */
const VALUE_SHAPED_FIELDS: Record<string, true> = { value: true, default: true, };
/** Browser-local keys: declared once here, never accepted as server config. */
interface LocalOnlyKey {
  key: string;
  surfaces: readonly Surface[];
  reason: string;
  owner: string;
}
const LOCAL_ONLY_KEYS: readonly LocalOnlyKey[] = [
  {
    key: EGUI_CONTEXT_KEY,
    surfaces: ["web", "egui",],
    reason: "browser-local htmx ↔ egui handoff context; never server config",
    owner: "egui-frontend",
  },
  {
    key: "localInferenceOptIn",
    surfaces: ["web",],
    reason: `browser-local inference opt-in (${LOCAL_INFERENCE_OPTIN_KEY}); never a PATCH /api/settings key`,
    owner: "web-frontend",
  },
];

/** Settings keys accepted by the API but deliberately absent from the settings page. */
interface ApiOnlyDisposition {
  reason: string;
  owner: string;
}
const API_ONLY_KEYS: Record<string, ApiOnlyDisposition> = {
  customInstructions: {
    reason: "steering instructions are managed by the two-tier custom-instructions feature, not the settings page",
    owner: "web-frontend",
  },
  comfyUiModels: {
    reason: "per-model ComfyUI overrides are managed by admin local-model/ComfyUI flows, not the settings page",
    owner: "web-frontend",
  },
};

/** Keys that stay config-file-only on every UI surface: credentials no UI may render or edit. */
const CONFIG_ONLY_KEYS: Record<string, { reason: string; owner: string }> = {
  "tui.sessionToken": {
    reason: "bearer credential consumed silently at boot; config-file only, never surfaced by any UI",
    owner: "tui-frontend",
  },
};

const TUI_PREFIX = "tui.";
const HARNESS_PREFIX = "harness.";
/** Admin toggles that do not appear as catalog fields. */
const HARNESS_ADMIN_KEYS: Record<string, true> = {
  [HARNESS_SETTINGS_ENABLED_KEY]: true,
  [HARNESS_SETTINGS_ACKS_KEY]: true,
  "harness.repoAccess": true,
};

interface SurfaceSources {
  sections: ConfigMenuSection[];
  userFields: ConfigMenuField[];
  settingsKeys: ReadonlySet<string>;
  tuiKeys: ReadonlySet<string>;
  harnessFileKeys: ReadonlySet<string>;
}

function loadSources(): SurfaceSources {
  return {
    sections: buildAdminConfigMenu(),
    userFields: buildUserConfigMenu()[0]?.fields ?? [],
    settingsKeys: new Set<string>(SettingsUpdateAllowedKeys,),
    tuiKeys: new Set(Object.keys(tuiMeta.properties,).map((key,) => `${TUI_PREFIX}${key}`),),
    harnessFileKeys: new Set(Object.keys(harnessMeta.properties,).map((key,) => `${HARNESS_PREFIX}${key}`),),
  };
}

/** Schema fields use their config path; standalone keys use their system_config key. */
function catalogKey(section: ConfigMenuSection, field: ConfigMenuField,): string {
  return field.path ?? field.key;
}

/** Canonical keys: catalog sections/fields, user allowlist, admin override keys, local keys. */
export function canonicalConfigKeys(): string[] {
  const { sections, settingsKeys, } = loadSources();
  return [
    ...new Set([
      ...sections.map((section,) => section.key),
      ...sections.flatMap((section,) => section.fields.map((field,) => catalogKey(section, field,))),
      ...settingsKeys,
      ...Object.keys(HARNESS_ADMIN_KEYS,),
      ...LOCAL_ONLY_KEYS.map((local,) => local.key),
    ],),
  ].sort();
}

/** Shared rationale for derived dispositions; no per-key rows. */
function withRationale(
  source: ConfigKeySource,
  web: Disposition,
  tui: Disposition,
  egui: Disposition,
  harness: Disposition,
): SurfaceEntry {
  let reason = "derived from shipped config builders";
  let owner = "config-parity";
  if (egui === "deferred") {
    reason = "egui has no settings UI (experimental; parity plan non-goals)";
    owner = "egui-frontend";
  } else if (tui === "not_applicable") {
    reason = `TUI consumes only ${TUI_PREFIX}* at boot`;
    owner = "tui-frontend";
  } else if (harness === "not_applicable") {
    reason = "not a harness admin setting";
    owner = "harness-frontend";
  } else if (web === "not_applicable") {
    reason = "no catalog field for this key";
    owner = "web-frontend";
  }
  return { source, web, tui, egui, harness, reason, owner, };
}

function tuiDisposition(key: string, sources: SurfaceSources,): Disposition {
  if (key === "tui" || sources.tuiKeys.has(key,)) { return "supported"; }
  if (key === "harness" || key.startsWith(HARNESS_PREFIX,)) { return "read_only"; }
  return "not_applicable";
}

function harnessDisposition(key: string, sources: SurfaceSources,): Disposition {
  if (key === "harness" || HARNESS_ADMIN_KEYS[key] === true) { return "supported"; }
  if (sources.harnessFileKeys.has(key,) || key.startsWith(HARNESS_PREFIX,)) { return "read_only"; }
  return "not_applicable";
}

/**
 * @param key Canonical key.
 * @param sources Shipped config catalogs.
 * @returns Derived entry, or undefined when no source can classify the key.
 */
function deriveEntry(key: string, sources: SurfaceSources,): SurfaceEntry | undefined {
  const configOnly = CONFIG_ONLY_KEYS[key];
  if (configOnly) {
    // Config-only keys are never a UI surface, whatever source would otherwise classify them.
    return {
      source: "schema",
      web: "not_applicable",
      tui: "not_applicable",
      egui: "not_applicable",
      harness: "not_applicable",
      reason: configOnly.reason,
      owner: configOnly.owner,
    };
  }

  const local = LOCAL_ONLY_KEYS.find((entry,) => entry.key === key);
  if (local) {
    return {
      source: "local",
      web: "local_only",
      tui: "not_applicable",
      egui: local.surfaces.includes("egui",) ? "local_only" : "deferred",
      harness: "not_applicable",
      reason: local.reason,
      owner: local.owner,
    };
  }

  if (sources.settingsKeys.has(key,)) {
    const apiOnly = API_ONLY_KEYS[key];
    if (apiOnly) {
      return {
        source: "settings",
        web: "api_only",
        tui: tuiDisposition(key, sources,),
        egui: "deferred",
        harness: harnessDisposition(key, sources,),
        reason: apiOnly.reason,
        owner: apiOnly.owner,
      };
    }
    const editable = sources.userFields.some((field,) => field.key === key && field.editable);
    return withRationale(
      "settings",
      editable ? "supported" : "not_applicable",
      tuiDisposition(key, sources,),
      "deferred",
      harnessDisposition(key, sources,),
    );
  }

  const section = sources.sections.find((entry,) => entry.key === key);
  if (section) {
    const web = section.fields.some((field,) => field.editable) ? "supported" : "read_only";
    return withRationale("schema", web, tuiDisposition(key, sources,), "deferred", harnessDisposition(key, sources,),);
  }

  for (const candidate of sources.sections) {
    const field = candidate.fields.find((entry,) => catalogKey(candidate, entry,) === key);
    if (field) {
      return withRationale(
        "schema",
        field.editable ? "supported" : "read_only",
        tuiDisposition(key, sources,),
        "deferred",
        harnessDisposition(key, sources,),
      );
    }
  }

  if (HARNESS_ADMIN_KEYS[key] === true) {
    return withRationale("schema", "supported", "read_only", "deferred", "supported",);
  }
  return undefined;
}

/** Derive every table row from the shipped sources; unknown keys stay unclassified. */
export function deriveConfigSurface(): ConfigSurfaceTable {
  const sources = loadSources();
  const keys: Record<string, SurfaceEntry> = {};
  for (const key of canonicalConfigKeys()) {
    const entry = deriveEntry(key, sources,);
    if (entry) { keys[key] = entry; }
  }
  return { version: 1, keys, fixed: FIXED_TUI_VALUES, };
}

/** Flag row fields that carry a config value instead of a key path or classification. */
function valueShapedProblems(key: string, row: object,): string[] {
  return Object.keys(row,)
    .filter((field,) => VALUE_SHAPED_FIELDS[field] === true)
    .map((field,) => `${key}: manifest row must not carry a ${field} (key paths and classifications only)`);
}
/** Validate the fixed-value rows: known disposition, rationale, source path. */
function fixedValueProblems(fixed: readonly FixedConfigValue[],): string[] {
  const problems: string[] = [];
  for (const entry of fixed) {
    if (!DISPOSITIONS.has(entry.disposition,)) {
      problems.push(`${entry.key}: invalid disposition ${String(entry.disposition,)}`,);
    } else if (RATIONALE_REQUIRED.has(entry.disposition,) && (!entry.reason?.trim() || !entry.owner?.trim())) {
      problems.push(`${entry.key}: ${entry.disposition} requires a reason and owner`,);
    }
    if (!entry.source?.trim()) {
      problems.push(`${entry.key}: fixed value requires a source path`,);
    }
    problems.push(...valueShapedProblems(entry.key, entry,),);
  }
  return problems;
}

/**
 * @param keys Canonical keys to check.
 * @param table Derived surface table (or an injected table for fail-closed tests).
 * @returns Actionable problems; empty when the table is current and complete.
 */
export function checkConfigSurface(keys: string[], table: ConfigSurfaceTable,): string[] {
  const problems: string[] = [];

  if (table.version !== 1) {
    problems.push(`table version must be 1, got ${String(table.version,)}`,);
    return problems;
  }

  const canonical = new Set(keys,);
  for (const key of keys) {
    if (!table.keys[key]) {
      problems.push(`unclassified key: ${key} (no derivation from canonical sources)`,);
    }
  }

  const { sections, settingsKeys, } = loadSources();
  const serverKeys = new Set([
    ...sections.map((section,) => section.key),
    ...sections.flatMap((section,) => section.fields.map((field,) => catalogKey(section, field,))),
    ...settingsKeys,
    ...Object.keys(HARNESS_ADMIN_KEYS,),
  ],);

  for (const [key, entry,] of Object.entries(table.keys,)) {
    if (!canonical.has(key,)) {
      problems.push(`stale derived entry: ${key} (key has no canonical source)`,);
      continue;
    }
    problems.push(...valueShapedProblems(key, entry,),);
    if (!KEY_SOURCES.has(entry.source,)) {
      problems.push(`${key}: unknown source ${String(entry.source,)}`,);
    }
    if (entry.source === "local" && serverKeys.has(key,)) {
      problems.push(`${key}: local-only key is server config`,);
    }
    for (const surface of SURFACES) {
      const disposition = entry[surface];
      if (!DISPOSITIONS.has(disposition,)) {
        problems.push(`${key}.${surface}: invalid disposition ${String(disposition,)}`,);
      } else if (RATIONALE_REQUIRED.has(disposition,) && (!entry.reason?.trim() || !entry.owner?.trim())) {
        problems.push(`${key}.${surface}: ${disposition} requires a reason and owner`,);
      }
    }
  }

  problems.push(...fixedValueProblems(table.fixed ?? [],),);

  return problems;
}

if (import.meta.main) {
  const keys = canonicalConfigKeys();
  const problems = checkConfigSurface(keys, deriveConfigSurface(),);
  if (problems.length > 0) {
    for (const problem of problems) {
      process.stdout.write(`config-surface: ${problem}\n`,);
    }
    process.exit(1,);
  }
  process.stdout.write(`config-surface: ${keys.length} keys derived\n`,);
}
