// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared RPG service utilities — deduplicated helpers used across service files.
 */
import type { InsertObject, Kysely, Selectable, } from "kysely";
import { getLogger, } from "../../logger";
import type { Logger, } from "../../logger";
import { safeJsonParse, uid, } from "../../utils";

/** Default page size for RPG service list queries. */
export const DEFAULT_LIST_LIMIT = 100;
/** Hard upper bound for a single RPG service list page. */
export const MAX_LIST_LIMIT = 500;

/** Optional limit/offset window accepted by RPG list services. */
export interface ListWindowOpts {
  limit?: number;
  offset?: number;
}

/**
 * Normalize a list window so every RPG list query stays bounded.
 * Defaults to `DEFAULT_LIST_LIMIT` and caps at `MAX_LIST_LIMIT`; non-finite
 * values fall back to defaults and offsets are floored at 0.
 * @param opts
 * @returns clamped `{ limit, offset }`
 */
export function resolveListWindow(opts?: ListWindowOpts,): { limit: number; offset: number } {
  const rawLimit = opts?.limit;
  const limit = rawLimit === undefined || !Number.isFinite(rawLimit,)
    ? DEFAULT_LIST_LIMIT
    : Math.min(Math.max(Math.trunc(rawLimit,), 1,), MAX_LIST_LIMIT,);
  const rawOffset = opts?.offset;
  const offset = rawOffset === undefined || !Number.isFinite(rawOffset,)
    ? 0
    : Math.max(Math.trunc(rawOffset,), 0,);
  return { limit, offset, };
}

/**
 * Create a module-scoped logger for RPG services.
 * Replaces the per-service `getLog()` wrapper pattern.
 * @param moduleName
 * @returns {Logger}
 */
export function getRpgLog(moduleName: string,): Logger {
  return getLogger().child({ module: moduleName, },);
}

/**
 * Generate a new ID and timestamp
 * @returns {{ id: string; now: string; }}
 */
export function nowAndId(): { id: string; now: string } {
  return { id: uid(), now: new Date().toISOString(), };
}

/**
 * Assert that at least one row was updated
 * @param numRows
 * @param label
 * @throws {Error} When no row was updated for the labeled table.
 * @returns {void}
 */
export function assertRowUpdated(numRows: number, label: string,): void {
  if (numRows === 0) {
    throw new Error(`${label} not found`,);
  }
}

/**
 * Assert that at least one row was deleted
 * @param numRows
 * @param label
 * @throws {Error} When no row was deleted for the labeled table.
 * @returns {void}
 */
export function assertRowDeleted(numRows: number, label: string,): void {
  if (numRows === 0) {
    throw new Error(`${label} not found`,);
  }
}

/**
 * Parse a JSON field safely from an unknown source, returning fallback on error or non-string input
 * @param raw
 * @param fallback
 * @returns {T}
 */
export function parseJsonField<T,>(raw: unknown, fallback: T,): T {
  if (typeof raw !== "string") { return fallback; }
  const result = safeJsonParse<T>(raw,);
  return result.ok ? result.value : fallback;
}

/**
 * Get or create a row — eliminates the get-then-insert pattern
 * @param db
 * @param table
 * @param findFn
 * @param insertData
 * @returns {Promise<Selectable<DB[T]>>}
 */
export async function getOrCreateRow<DB, T extends keyof DB & string,>(
  db: Kysely<DB>,
  table: T,
  findFn: () => Promise<Selectable<DB[T]> | undefined>,
  insertData: InsertObject<DB, T>,
): Promise<Selectable<DB[T]>> {
  const existing = await findFn();
  if (existing) { return existing; }
  await db.insertInto(table,).values(insertData,).execute();
  return insertData as unknown as Selectable<DB[T]>;
}
