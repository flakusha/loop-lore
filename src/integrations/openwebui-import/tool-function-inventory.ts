// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { isRecord, safeJsonParse, } from "../../utils";
import {
  defaultRedactHomePath,
  isDeniedConfigKey,
  redactHomePath,
} from "./redaction";
import { openReadOnlySqlite, readOpenWebUiSource, } from "./source-reader";
import type { OpenWebUiSourceManifest, ReadOpenWebUiSourceOptions, } from "./types";

const SOURCE = "openwebui" as const;

export const TOOL_FUNCTION_INVENTORY_WARNING =
  "OpenWebUI tool/function/skill artifacts are inert inventory only: untrusted, never execute, never register as loop-lore plugins/tools.";

const TOOL_TABLES = ["tool", "tool_history",] as const;
const FUNCTION_TABLES = ["function", "function_history",] as const;

type KnownKind =
  | "tool"
  | "tool_history"
  | "function"
  | "function_history"
  | "skill"
  | "skill_history"
  | "skill_other";

export interface OpenWebUiToolFunctionInventoryItem {
  kind: KnownKind;
  source: "openwebui";
  sourceTable: string;
  sourceId: string;
  name: string | null;
  itemType: string | null;
  description: string | null;
  /** Small safe metadata summary (description/title/manifest hints only). No code/valves/spec bodies. */
  metaSummary: Record<string, unknown> | null;
  versionId: string | null;
  isActive: boolean | null;
  isGlobal: boolean | null;
  createdAt: number | null;
  updatedAt: number | null;
  /** Code/content bodies are never emitted. */
  codeState: "quarantined_omitted" | "none";
  /** Valves/secrets are never emitted. */
  valvesState: "redacted_omitted" | "none";
  untrusted: true;
  runtimeRegistered: false;
}

export interface OpenWebUiConfigKeyInventoryItem {
  key: string;
  /** Value is always omitted/redacted (names only). */
  valueState: "redacted_omitted";
  secretBearing: boolean;
}

export interface OpenWebUiToolFunctionInventory {
  items: OpenWebUiToolFunctionInventoryItem[];
  /** Relevant OpenWebUI config key names (tool/function/skill/plugin/valve related). Values never emitted. */
  configKeys: OpenWebUiConfigKeyInventoryItem[];
  warnings: string[];
  /** Counts by source table (present tables only). */
  counts: Record<string, number>;
}

export interface ReadOpenWebUiToolFunctionInventoryResult extends OpenWebUiToolFunctionInventory {
  manifest: OpenWebUiSourceManifest;
  sourceRoot: string;
  snapshotPath: string;
  cleanup: () => void;
}

export interface ExtractOpenWebUiToolFunctionInventoryOptions {
  /** Home path to redact from emitted strings. Default: `process.env.HOME`. Pass `null` to disable. */
  homePath?: string | null;
}

function tableExists(db: Database, table: string,): boolean {
  const row = db
    .query<{ name: string }, [string,]>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name = ?",
    )
    .get(table,);

  return row !== null;
}

function listAllTableNames(db: Database,): string[] {
  return db
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((r,) => r.name);
}

function tableColumns(db: Database, table: string,): Set<string> {
  const rows = db.query<{ name: string }, []>(`PRAGMA table_info("${table.replace(/"/g, '""',)}")`,).all();
  return new Set(rows.map((r,) => r.name.toLowerCase()),);
}

function asTrimmedString(value: unknown,): string | null {
  if (typeof value !== "string") { return null; }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function normalizeEpoch(value: unknown,): number | null {
  if (typeof value === "number" && Number.isFinite(value,)) { return Math.trunc(value,); }
  if (typeof value === "bigint") { return Number(value,); }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value,);
    if (Number.isFinite(n,)) { return Math.trunc(n,); }
  }

  return null;
}

function normalizeBool(value: unknown,): boolean | null {
  if (typeof value === "boolean") { return value; }
  if (typeof value === "number") {
    if (value === 0) { return false; }
    if (value === 1) { return true; }
  }

  return null;
}

function parseJsonColumn(value: unknown,): unknown {
  if (typeof value !== "string" || value.trim() === "") { return null; }
  const parsed = safeJsonParse<unknown>(value,);
  return parsed.ok ? parsed.value : null;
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

function readInventoryRows(
  db: Database,
  table: string,
  homePath: string | null | undefined,
): { items: OpenWebUiToolFunctionInventoryItem[]; warnings: string[] } {
  const warnings: string[] = [];
  if (!tableExists(db, table,)) { return { items: [], warnings, }; }

  const cols = tableColumns(db, table,);
  const idCol = cols.has("id",)
    ? "id"
    : cols.has("tool_id",)
    ? "tool_id"
    : cols.has("function_id",)
    ? "function_id"
    : cols.has("skill_id",)
    ? "skill_id"
    : cols.has("name",)
    ? "name"
    : cols.has("command",)
    ? "command"
    : null;

  const col = (name: string, alias = name,): string =>
    cols.has(name.toLowerCase(),)
      ? `"${name.replace(/"/g, '""',)}" AS "${alias}"`
      : `NULL AS "${alias}"`;

  // Never select content/code/script/specs/valves columns.
  const sql = `
    SELECT
      ${col(idCol ?? "id", "source_id",)},
      ${col("name",)},
      ${col("type", "item_type",)},
      ${col("meta",)},
      ${col("description",)},
      ${col("version_id",)},
      ${col("is_active",)},
      ${col("is_global",)},
      ${col("created_at",)},
      ${col("updated_at",)}
    FROM "${table.replace(/"/g, '""',)}"
    ORDER BY 1 ASC
  `;

  type Row = {
    source_id: unknown;
    name: unknown;
    item_type: unknown;
    meta: unknown;
    description: unknown;
    version_id: unknown;
    is_active: unknown;
    is_global: unknown;
    created_at: unknown;
    updated_at: unknown;
  };

  let rows: Row[];
  try {
    rows = db.query<Row, []>(sql,).all();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err,);
    warnings.push(`Failed to read ${table}: ${msg}`,);
    return { items: [], warnings, };
  }

  const kind = kindForTable(table,);
  const items: OpenWebUiToolFunctionInventoryItem[] = rows.map((row, index,) => {
    const rawId = asTrimmedString(
      typeof row.source_id === "string" || typeof row.source_id === "number"
        ? String(row.source_id,)
        : null,
    );

    const sourceId = rawId ?? `${table}:${index + 1}`;
    const meta = parseJsonColumn(row.meta,);
    const metaSummary = pickMetaSummary(meta, homePath,);
    const directDescription = redactStr(row.description, homePath,);
    const metaDescription = metaSummary && typeof metaSummary.description === "string"
      ? metaSummary.description
      : null;

    const description = directDescription ?? metaDescription;
    const hasCode = cols.has("content",) || cols.has("code",) || cols.has("script",);
    const hasValves = cols.has("valves",);

    return {
      kind,
      source: SOURCE,
      sourceTable: table,
      sourceId,
      name: redactStr(row.name, homePath,),
      itemType: itemTypeForTable(table, row.item_type,),
      description,
      metaSummary,
      versionId: asTrimmedString(row.version_id,) ??
        (typeof row.version_id === "number" ? String(row.version_id,) : null),
      isActive: normalizeBool(row.is_active,),
      isGlobal: normalizeBool(row.is_global,),
      createdAt: normalizeEpoch(row.created_at,),
      updatedAt: normalizeEpoch(row.updated_at,),
      codeState: hasCode ? "quarantined_omitted" : "none",
      valvesState: hasValves ? "redacted_omitted" : "none",
      untrusted: true,
      runtimeRegistered: false,
    };
  },);

  items.sort((a, b,) => {
    const byTable = a.sourceTable.localeCompare(b.sourceTable,);
    if (byTable !== 0) { return byTable; }
    const byId = a.sourceId.localeCompare(b.sourceId,);
    if (byId !== 0) { return byId; }
    return (a.name ?? "").localeCompare(b.name ?? "",);
  },);

  return { items, warnings, };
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

/**
 * Extract a redacted, inert inventory of OpenWebUI tool/function/skill records.
 *
 * Safety invariants:
 * - Read-only DB access (caller should pass a read-only/snapshot DB).
 * - No code/content bodies emitted (quarantined marker only).
 * - No valves or secret-bearing config values emitted (names only for config).
 * - No plugin/tool registration; items are marked untrusted and runtimeRegistered=false.
 */
export function extractOpenWebUiToolFunctionInventoryFromDb(
  db: Database,
  opts: ExtractOpenWebUiToolFunctionInventoryOptions = {},
): OpenWebUiToolFunctionInventory {
  const homePath = opts.homePath === undefined ? defaultRedactHomePath() : opts.homePath;
  const warnings: string[] = [TOOL_FUNCTION_INVENTORY_WARNING,];
  const items: OpenWebUiToolFunctionInventoryItem[] = [];
  const counts: Record<string, number> = {};

  const allTables = new Set(listAllTableNames(db,).map((t,) => t.toLowerCase()),);
  const skillTables = [...allTables,]
    .filter((t,) => t === "skill" || t.startsWith("skill_",))
    .sort((a, b,) => a.localeCompare(b,));

  const candidateTables = [
    ...TOOL_TABLES.filter((t,) => allTables.has(t,)),
    ...FUNCTION_TABLES.filter((t,) => allTables.has(t,)),
    ...skillTables,
  ];

  const seen = new Set<string>();
  const orderedTables = candidateTables.filter((t,) => {
    if (seen.has(t,)) { return false; }
    seen.add(t,);
    return true;
  },);

  for (const table of orderedTables) {
    const result = readInventoryRows(db, table, homePath,);
    warnings.push(...result.warnings,);
    items.push(...result.items,);
    counts[table] = result.items.length;
  }

  const config = readRelevantConfigKeys(db, homePath,);
  warnings.push(...config.warnings,);

  items.sort((a, b,) => {
    const byTable = a.sourceTable.localeCompare(b.sourceTable,);
    if (byTable !== 0) { return byTable; }
    const byId = a.sourceId.localeCompare(b.sourceId,);
    if (byId !== 0) { return byId; }
    return (a.name ?? "").localeCompare(b.name ?? "",);
  },);

  return {
    items,
    configKeys: config.configKeys,
    warnings,
    counts,
  };
}

/**
 * Snapshot-path convenience wrapper. Opens read-only; does not create/cleanup snapshot.
 */
export function extractOpenWebUiToolFunctionInventoryFromSnapshot(
  snapshotPath: string,
  opts: ExtractOpenWebUiToolFunctionInventoryOptions = {},
): OpenWebUiToolFunctionInventory {
  const db = openReadOnlySqlite(snapshotPath,);
  try {
    return extractOpenWebUiToolFunctionInventoryFromDb(db, opts,);
  } finally {
    db.close();
  }
}

/**
 * Read an OpenWebUI source and extract the tool/function/skill inventory.
 * Caller owns `cleanup()`.
 *
 * @throws {OpenWebUiImportError} When source validation, snapshotting, or database open/read fails.
 */
export function readOpenWebUiToolFunctionInventory(
  sourceRootInput: string,
  opts: ExtractOpenWebUiToolFunctionInventoryOptions = {},
  sourceOpts: ReadOpenWebUiSourceOptions = {},
): ReadOpenWebUiToolFunctionInventoryResult {
  const source = readOpenWebUiSource(sourceRootInput, sourceOpts,);
  try {
    const db = openReadOnlySqlite(source.snapshotPath,);
    try {
      const extracted = extractOpenWebUiToolFunctionInventoryFromDb(db, opts,);
      return {
        ...extracted,
        manifest: source.manifest,
        sourceRoot: source.sourceRoot,
        snapshotPath: source.snapshotPath,
        cleanup: source.cleanup,
      };
    } finally {
      db.close();
    }
  } catch (err) {
    source.cleanup();
    throw err;
  }
}
