// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { defaultRedactHomePath, } from "./redaction";
import { openReadOnlySqlite, readOpenWebUiSource, } from "./source-reader";
import { toolFunctionInventoryRows, } from "./tool-function-inventory-rows";
import { toolFunctionInventorySupport, } from "./tool-function-inventory-support";
import { TOOL_FUNCTION_INVENTORY_WARNING, } from "./tool-function-inventory-types";
import type {
  ExtractOpenWebUiToolFunctionInventoryOptions,
  OpenWebUiToolFunctionInventory,
  OpenWebUiToolFunctionInventoryItem,
  ReadOpenWebUiToolFunctionInventoryResult,
} from "./tool-function-inventory-types";
import type { ReadOpenWebUiSourceOptions, } from "./types";

export { TOOL_FUNCTION_INVENTORY_WARNING, } from "./tool-function-inventory-types";
export type {
  ExtractOpenWebUiToolFunctionInventoryOptions,
  OpenWebUiConfigKeyInventoryItem,
  OpenWebUiToolFunctionInventory,
  OpenWebUiToolFunctionInventoryItem,
  ReadOpenWebUiToolFunctionInventoryResult,
} from "./tool-function-inventory-types";

const { FUNCTION_TABLES, TOOL_TABLES, listAllTableNames, readRelevantConfigKeys, } = toolFunctionInventorySupport;
const { readInventoryRows, } = toolFunctionInventoryRows;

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
