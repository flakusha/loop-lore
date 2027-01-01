// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared RPG service utilities — deduplicated helpers used across service files.
 */
import type { InsertObject, Kysely, Selectable, } from "kysely";
import { getLogger, } from "../../logger";
import type { Logger, } from "../../logger";
import { safeJsonParse, uid, } from "../../utils";

/** Hard upper bound for a single explicitly paginated RPG list page. */
export const MAX_LIST_LIMIT = 500;

/** Optional limit/offset window accepted by RPG list services. */
export interface ListWindowOpts {
  limit?: number;
  offset?: number;
}

/** Query subset needed to apply a list window. */
interface ListWindowQuery<Q,> {
  limit(limit: number,): Q;
  offset(offset: number,): Q;
}

/**
 * Normalize a list window. An omitted `limit` leaves the list unbounded so
 * existing callers keep full results; supplying a limit clamps it to
 * `[1, MAX_LIST_LIMIT]`. Non-finite limits cap at `MAX_LIST_LIMIT`, offsets are
 * floored at 0, and an offset without a limit applies `MAX_LIST_LIMIT` so
 * SQLite always receives a valid limit+offset pair.
 * @param opts
 * @returns normalized `{ limit, offset }` (limit `undefined` means unbounded)
 */
export function resolveListWindow(
  opts?: ListWindowOpts,
): { limit: number | undefined; offset: number } {
  const rawOffset = opts?.offset;
  const offset = rawOffset === undefined || !Number.isFinite(rawOffset,)
    ? 0
    : Math.max(Math.trunc(rawOffset,), 0,);

  const rawLimit = opts?.limit;
  let limit: number | undefined;
  if (rawLimit === undefined) {
    limit = offset > 0 ? MAX_LIST_LIMIT : undefined;
  } else if (!Number.isFinite(rawLimit,)) {
    limit = MAX_LIST_LIMIT;
  } else {
    limit = Math.min(Math.max(Math.trunc(rawLimit,), 1,), MAX_LIST_LIMIT,);
  }

  return { limit, offset, };
}

/**
 * Apply an optional list window to a query. When no limit is requested the
 * query is returned unchanged (unbounded); explicit limits are clamped.
 * @param query
 * @param opts
 * @returns query with limit/offset applied when bounded
 */
export function applyListWindow<Q extends ListWindowQuery<Q>,>(
  query: Q,
  opts?: ListWindowOpts,
): Q {
  const { limit, offset, } = resolveListWindow(opts,);
  if (limit === undefined) { return query; }
  return query.limit(limit,).offset(offset,);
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
