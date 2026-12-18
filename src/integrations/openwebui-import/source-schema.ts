// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { safeJsonParse, } from "../../utils";
import { isDeniedConfigKey, isDeniedSecretTable, } from "./redaction";
import type { OpenWebUiSourceFeatures, } from "./types";

/** Tables we probe for schema/feature detection and counts. */
export const OPENWEBUI_PROBE_TABLES = [
  "alembic_version",
  "chat",
  "chat_message",
  "file",
  "chat_file",
  "folder",
  "tag",
  "resource_tag",
  "model",
  "memory",
  "note",
  "prompt",
  "tool",
  "function",
  "config",
] as const;

export type OpenWebUiProbeTable = (typeof OPENWEBUI_PROBE_TABLES)[number];

export interface OpenWebUiSchemaInfo {
  alembicVersion: string | null;
  tablesPresent: string[];
  columnsByTable: Record<string, string[]>;
  features: OpenWebUiSourceFeatures;
  warnings: string[];
}

function listTableNames(db: Database,): string[] {
  const rows = db
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();

  return rows.map((r,) => r.name);
}

function listColumns(db: Database, table: string,): string[] {
  // Table name comes from sqlite_master, not user input.
  const rows = db.query<{ name: string }, []>(`PRAGMA table_info(\"${table.replace(/\"/g, '""',)}\")`,).all();
  return rows.map((r,) => r.name);
}

function readAlembicVersion(db: Database, tables: Set<string>,): string | null {
  if (!tables.has("alembic_version",)) { return null; }
  try {
    const row = db.query<{ version_num: string }, []>("SELECT version_num FROM alembic_version LIMIT 1",).get();
    return row?.version_num ?? null;
  } catch {
    return null;
  }
}

function sampleChatBlobHasHistoryOrMessages(db: Database, tables: Set<string>,): boolean {
  if (!tables.has("chat",)) { return false; }
  try {
    const cols = new Set(listColumns(db, "chat",),);
    if (!cols.has("chat",)) { return false; }
    const rows = db
      .query<{ chat: string | null }, []>(
        "SELECT chat FROM chat WHERE chat IS NOT NULL AND chat != '' LIMIT 20",
      )
      .all();

    for (const row of rows) {
      if (!row.chat) { continue; }
      const parsed = safeJsonParse<unknown>(row.chat,);
      if (!parsed.ok) { continue; }
      const value = parsed.value;
      if (!value || typeof value !== "object" || Array.isArray(value,)) { continue; }
      const obj = value as Record<string, unknown>;
      if ("history" in obj || "messages" in obj) { return true; }
    }

    return false;
  } catch {
    return false;
  }
}

function detectNormalizedChatMessage(db: Database, tables: Set<string>,): boolean {
  if (!tables.has("chat_message",)) { return false; }
  // Feature detection by table/column presence, not version string.
  const cols = new Set(listColumns(db, "chat_message",),);
  return cols.has("id",) && cols.has("chat_id",) && cols.has("content",);
}

/** Detect OpenWebUI schema/features from a read-only snapshot DB. */
export function detectOpenWebUiSchema(db: Database,): OpenWebUiSchemaInfo {
  const allTables = listTableNames(db,);
  const tableSet = new Set(allTables,);
  const tablesPresent = OPENWEBUI_PROBE_TABLES.filter((t,) => tableSet.has(t,));

  const columnsByTable: Record<string, string[]> = {};
  for (const table of tablesPresent) {
    try {
      columnsByTable[table] = listColumns(db, table,);
    } catch {
      columnsByTable[table] = [];
    }
  }

  const warnings: string[] = [];
  const alembicVersion = readAlembicVersion(db, tableSet,);
  if (tableSet.has("migratehistory",) && !tableSet.has("alembic_version",)) {
    warnings.push("Legacy migratehistory table present without alembic_version",);
  }

  if (!tableSet.has("chat",)) {
    warnings.push("chat table not found; source may not be an OpenWebUI database",);
  }

  const features: OpenWebUiSourceFeatures = {
    normalized_chat_message: detectNormalizedChatMessage(db, tableSet,),
    chat_blob_history: sampleChatBlobHasHistoryOrMessages(db, tableSet,),
  };

  return { alembicVersion, tablesPresent, columnsByTable, features, warnings, };
}

/** Row counts for selected present tables. */
export function collectOpenWebUiCounts(
  db: Database,
  tablesPresent: readonly string[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of tablesPresent) {
    try {
      const row = db
        .query<{ count: number }, []>(
          `SELECT COUNT(*) as count FROM \"${table.replace(/\"/g, '""',)}\"`,
        )
        .get();

      counts[table] = row?.count ?? 0;
    } catch {
      counts[table] = -1;
    }
  }

  return counts;
}

export function countOpenWebUiSkippedSecrets(db: Database,): number {
  const allTables = listTableNames(db,);
  let count = 0;

  for (const table of allTables) {
    if (!isDeniedSecretTable(table,)) { continue; }
    try {
      const row = db
        .query<{ count: number }, []>(`SELECT COUNT(*) as count FROM "${table.replace(/"/g, '""',)}"`,)
        .get();

      count += row?.count ?? 0;
    } catch {
      // Ignore unreadable denied table; do not emit table contents.
    }
  }

  if (allTables.includes("config",)) {
    try {
      const rows = db
        .query<{ data: string | null }, []>("SELECT data FROM config WHERE data IS NOT NULL AND data != ''",)
        .all();

      for (const row of rows) {
        if (!row.data) { continue; }
        const parsed = safeJsonParse<unknown>(row.data,);
        if (!parsed.ok || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value,)) {
          continue;
        }

        for (const key of Object.keys(parsed.value as Record<string, unknown>,)) {
          if (isDeniedConfigKey(key,)) {
            count += 1;
          }
        }
      }
    } catch {
      // Ignore malformed config rows; no secret values are surfaced.
    }
  }

  return count;
}
