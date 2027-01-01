// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { toolFunctionInventorySupport, } from "./tool-function-inventory-support";
import type { OpenWebUiToolFunctionInventoryItem, } from "./tool-function-inventory-types";

const {
  SOURCE,
  asTrimmedString,
  itemTypeForTable,
  kindForTable,
  normalizeBool,
  normalizeEpoch,
  parseJsonColumn,
  pickMetaSummary,
  redactStr,
  tableColumns,
  tableExists,
} = toolFunctionInventorySupport;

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

// Internal row-reader bundle consumed by the public entry points.
export const toolFunctionInventoryRows = { readInventoryRows, };
