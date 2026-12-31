// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/integrations/openwebui-import/sqlite-helpers.ts
//
// Shared SQLite introspection for OpenWebUI import. Quoted identifiers
// prevent breakage on unusual names; column names are lowercased so callers
// can use lowercase literals regardless of source casing. Missing/unreadable
// tables return empty column sets (callers that need a hard "table required"
// error check the result themselves).

import type { Database, } from "bun:sqlite";

/** True when `table` exists in the attached SQLite schema. */
export function hasTable(db: Database, table: string,): boolean {
  const row = db.query<{ name: string }, [string,]>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name = ? LIMIT 1",
  ).get(table,);

  return row != null;
}

/**
 * Lowercased column names for `table`, or empty set when missing/unreadable.
 * Quoted identifier prevents breakage on unusual table names.
 */
export function tableColumns(db: Database, table: string,): Set<string> {
  try {
    const rows = db.query<{ name: string }, []>(
      `PRAGMA table_info("${table.replaceAll('"', '""',)}")`,
    ).all();

    return new Set(rows.map((r,) => r.name.toLowerCase()),);
  } catch {
    return new Set();
  }
}
