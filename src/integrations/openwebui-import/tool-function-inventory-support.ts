// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { isDeniedConfigKey, redactHomePath, } from "./redaction";
import type {
  KnownKind,
  OpenWebUiConfigKeyInventoryItem,
} from "./tool-function-inventory-types";
import { asTrimmedString, } from "./value-helpers";


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { normalizeEpoch, } from "./normalize-epoch";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { parseJsonColumn, } from "./json-column";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { isRecord, } from "../../utils";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

const SOURCE = "openwebui" as const;

const TOOL_TABLES = ["tool", "tool_history",] as const;
const FUNCTION_TABLES = ["function", "function_history",] as const;
function listAllTableNames(db: Database,): string[] {
  return db
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((r,) => r.name);
}

function normalizeBool(value: unknown,): boolean | null {
  if (typeof value === "boolean") { return value; }
  if (typeof value === "number") {
    if (value === 0) { return false; }
    if (value === 1) { return true; }
  }

  return null;
}
function redactStr(value: unknown, homePath: string | null | undefined,): string | null {
  const s = asTrimmedString(value,);
  if (s === null) { return null; }
  return redactHomePath(s, homePath,);
}

function pickMetaSummary(meta: unknown, homePath: string | null | undefined,): Record<string, unknown> | null {
  if (!isRecord(meta,)) { return null; }
  const out: Record<string, unknown> = {};

  const description = redactStr(meta.description, homePath,);
  if (description !== null) { out.description = description; }

  const title = redactStr(meta.title, homePath,);
  if (title !== null) { out.title = title; }

  const manifest = isRecord(meta.manifest,) ? meta.manifest : null;
  if (manifest) {
    const manifestSummary: Record<string, unknown> = {};
    const mTitle = redactStr(manifest.title ?? manifest.name, homePath,);
    if (mTitle !== null) { manifestSummary.title = mTitle; }
    const mDesc = redactStr(manifest.description, homePath,);
    if (mDesc !== null) { manifestSummary.description = mDesc; }
    const mVersion = redactStr(manifest.version, homePath,);
    if (mVersion !== null) { manifestSummary.version = mVersion; }
    const mAuthor = redactStr(manifest.author, homePath,);
    if (mAuthor !== null) { manifestSummary.author = mAuthor; }
    if (Object.keys(manifestSummary,).length > 0) { out.manifest = manifestSummary; }
  }

  return Object.keys(out,).length > 0 ? out : null;
}

function kindForTable(table: string,): KnownKind {
  if (table === "tool") { return "tool"; }
  if (table === "tool_history") { return "tool_history"; }
  if (table === "function") { return "function"; }
  if (table === "function_history") { return "function_history"; }
  if (table === "skill") { return "skill"; }
  if (table === "skill_history") { return "skill_history"; }
  return "skill_other";
}

function itemTypeForTable(table: string, rowType: unknown,): string | null {
  const explicit = asTrimmedString(rowType,);
  if (explicit) { return explicit.toLowerCase(); }
  if (table.startsWith("tool",)) { return "tool"; }
  if (table.startsWith("function",)) { return "function"; }
  if (table.startsWith("skill",)) { return "skill"; }
  return null;
}

function isRelevantConfigKey(key: string,): boolean {
  return /(^|[._:-])(tool|tools|function|functions|skill|skills|plugin|plugins|valve|valves)([._:-]|$)/i.test(
    key,
  ) || /tool_server/i.test(key,);
}

function readConfigKeysFromKeyValueRows(
  db: Database,
): { keys: string[]; warnings: string[] } {
  const warnings: string[] = [];
  try {
    const rows = db.query<{ key: unknown }, []>("SELECT key FROM config ORDER BY key ASC",).all();
    const keys: string[] = [];
    for (const row of rows) {
      const key = asTrimmedString(row.key,);
      if (key) { keys.push(key,); }
    }

    return { keys, warnings, };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err,);
    warnings.push(`Failed to read config keys: ${msg}`,);
    return { keys: [], warnings, };
  }
}

function collectTopLevelKeys(value: unknown, prefix = "", out: Set<string> = new Set(), depth = 0,): Set<string> {
  if (depth > 4 || !isRecord(value,)) { return out; }
  for (const [k, v,] of Object.entries(value,)) {
    const full = prefix ? `${prefix}.${k}` : k;
    out.add(full,);
    // Include one level of nesting for structured config (e.g. tool_server.connections)
    // but never emit values.
    if (depth < 2 && isRecord(v,)) {
      for (const nested of Object.keys(v,)) {
        out.add(`${full}.${nested}`,);
      }
    }
  }

  return out;
}

function readConfigKeysFromDataBlob(
  db: Database,
): { keys: string[]; warnings: string[] } {
  const warnings: string[] = [];
  try {
    const rows = db.query<{ data: unknown }, []>("SELECT data FROM config",).all();
    const keys = new Set<string>();
    for (const row of rows) {
      const parsed = parseJsonColumn(row.data,);
      if (isRecord(parsed,)) {
        collectTopLevelKeys(parsed, "", keys, 0,);
      }
    }

    return { keys: [...keys,].sort((a, b,) => a.localeCompare(b,)), warnings, };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err,);
    warnings.push(`Failed to read config data blob: ${msg}`,);
    return { keys: [], warnings, };
  }
}

function readRelevantConfigKeys(
  db: Database,
  homePath: string | null | undefined,
): { configKeys: OpenWebUiConfigKeyInventoryItem[]; warnings: string[] } {
  const warnings: string[] = [];
  if (!tableExists(db, "config",)) { return { configKeys: [], warnings, }; }

  const cols = tableColumns(db, "config",);
  let keys: string[] = [];

  if (cols.has("key",)) {
    const r = readConfigKeysFromKeyValueRows(db,);
    keys = r.keys;
    warnings.push(...r.warnings,);
  } else if (cols.has("data",)) {
    const r = readConfigKeysFromDataBlob(db,);
    keys = r.keys;
    warnings.push(...r.warnings,);
  } else {
    warnings.push("config table present but no recognized key/data column; skipped config key inventory",);
    return { configKeys: [], warnings, };
  }

  const relevant = keys
    .filter((k,) => isRelevantConfigKey(k,))
    .map((k,) => redactHomePath(k, homePath,))
    .filter((k,) => k.trim() !== "")
    .sort((a, b,) => a.localeCompare(b,));

  const deduped = [...new Set(relevant,),];

  const configKeys: OpenWebUiConfigKeyInventoryItem[] = deduped.map((key,) => ({
    key,
    valueState: "redacted_omitted",
    secretBearing: isDeniedConfigKey(key,),
  }));

  return { configKeys, warnings, };
}

// Internal helper bundle shared between the row reader and the public entry points.
export const toolFunctionInventorySupport = {
  FUNCTION_TABLES,
  SOURCE,
  TOOL_TABLES,
  asTrimmedString,
  itemTypeForTable,
  kindForTable,
  listAllTableNames,
  normalizeBool,
  normalizeEpoch,
  parseJsonColumn,
  pickMetaSummary,
  readRelevantConfigKeys,
  redactStr,
  tableColumns,
  tableExists,
};
