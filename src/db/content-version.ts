// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Content-versioning registry + envelope builder.
 *
 * Maps `(table, content_version)` to `(column_projection)` so a batch runner can
 * recompute `record_hash` for every row when the envelope shape changes.
 *
 * The registry is process-local (no DB persistence) — it is populated by
 * service-layer hooks AND by migration `up()` bodies that add tracked columns.
 * Idempotent on duplicate `(table, content_version)` registrations.
 *
 * Why this lives in src/db/ and not packages/core/src/hash/:
 *   - The registry is consumed by `runBatchRefresh` which talks to the
 *     database. It is an orchestration concern, not a pure-hash concern.
 *   - packages/core/src/hash/record-hash.ts is pure (no I/O); src/db/content-version.ts
 *     performs SQL I/O via `Kysely<DB>`. Separation lets the pure
 *     helper stay side-effect-free and testable without a DB.
 * @see TASK-middleware-migration-compaction-data-version-hash.md
 * @see epic-content-hashing-distributed-integrity.md
 */

import type { Kysely, } from "kysely";
import { asTableName, computeRecordHash, type TableName, } from "../hash/record-hash";
import type { DB, } from "./schema";

/**
 * Runtime-registry view of the DB: table and column names come from
 * `REGISTRY`, so they are plain strings rather than `keyof DB`.
 */
type DynamicSchema = Record<string, Record<string, unknown>>;

/** A registered content version. */
interface ContentVersion {
  /** Tracked columns (canonical order, lower case). */
  columns: readonly string[];
}

/** Process-local registry: table → content_version → projection. */
const REGISTRY = new Map<string, Map<number, ContentVersion>>();

/**
 * Register a content-version projection for `(table, content_version)`.
 *
 * Idempotent: registering the same `(table, content_version)` twice with the
 * same `columns` array is a no-op. Registering with DIFFERENT columns for
 * the same version throws — it is a programming error that would silently
 * invalidate every cached `record_hash`.
 * @param table - Canonical table name.
 * @param contentVersion - The integer version this projection belongs to.
 * @param columns - Tracked columns (lowercase). Order matters: hashes are
 *   sensitive to the projection order via the canonical JSON envelope.
 * @throws {Error} when the same `(table, content_version)` is re-registered with a different `columns` array.
 * @returns {void}
 */
export function registerContentVersion(
  table: string,
  contentVersion: number,
  columns: readonly string[],
): void {
  if (!Number.isInteger(contentVersion,) || contentVersion < 0) {
    throw new Error(`content-version: invalid content_version ${contentVersion}`,);
  }

  if (columns.length === 0) {
    throw new Error(`content-version: empty column projection for ${table}@v${contentVersion}`,);
  }

  const normalized = [...columns,].map((c,) => c.toLowerCase()).sort();
  const existing = REGISTRY.get(table,);
  const current = existing?.get(contentVersion,);
  if (current) {
    if (
      current.columns.length === normalized.length &&
      current.columns.every((c, i,) => c === normalized[i])
    ) {
      return; // idempotent re-registration
    }

    throw new Error(
      `content-version: ${table}@v${contentVersion} already registered with different columns`,
    );
  }

  if (!existing) {
    REGISTRY.set(table, new Map(),);
  }

  REGISTRY.get(table,)!.set(contentVersion, { columns: normalized, },);
}

/**
 * Build the canonical JSON envelope for a row at its `content_version`.
 *
 * `table` is branded inside; the helper looks up the column projection for
 * `(table, row.content_version)` and emits the projection's columns as a plain
 * object — the same envelope shape that `computeRecordHash` signs. Callers
 * wrap the result with `computeRecordHash` to produce the digest.
 * @param table - Canonical table name (use `asTableName`).
 * @param row - A row object containing at minimum `id` and `content_version`.
 * @returns The canonical envelope object (un-hashed). Returns `null` when
 *   the projection is unknown — callers MUST treat this as a backfill
 *   failure (the migration that should have registered the projection
 *   was never run, or the registry was cleared).
 */
export function getContentEnvelope(
  table: TableName,
  row: { content_version: number } & Record<string, unknown>,
): Record<string, unknown> | null {
  const projection = REGISTRY.get(table,);
  if (!projection) { return null; }
  const cv = projection.get(row.content_version,);
  if (!cv) { return null; }
  const envelope: Record<string, unknown> = {};
  for (const col of cv.columns) {
    const value = (row as Record<string, unknown>)[col];
    if (value !== undefined) { envelope[col] = value; }
  }

  return envelope;
}

/**
 * Compute the canonical record_hash for a row at its `content_version`.
 *
 * Convenience wrapper around `getContentEnvelope` + `computeRecordHash`.
 * Returns `null` when the projection is missing (callers log + skip).
 * @param table - Canonical table name.
 * @param row - A row object containing `id` + `content_version` + the tracked columns.
 * @returns void
 */
export function computeRowHash(
  table: TableName,
  row: { id: string; content_version: number } & Record<string, unknown>,
): string | null {
  const envelope = getContentEnvelope(table, row,);
  if (!envelope) { return null; }
  // The PK is always part of the envelope; the envelope projection columns
  // are content-defining (the row's tracked columns). computeRecordHash
  // adds `v` automatically via its internal stamping.
  return computeRecordHash(table, row.id, envelope,);
}

/**
 * Recompute `record_hash` for every row of a table where the tracked
 * columns changed since the last refresh.
 *
 * Strategy: select all `(id, content_version, *tracked_columns*)` rows in
 * batches of `opts.batchSize`, compute the hash in-process, and UPDATE.
 * The `WHERE content_version = ?` predicate lets a future migration increment
 * `content_version` and re-run the refresh — rows at the previous version are
 * re-hashed with the new projection on the next call.
 * @param database - Kysely handle over the generated `DB`; the table and
 *   column set come from the runtime registry, so the query body uses a
 *   dynamic view of the same handle.
 * @param table - Canonical table name.
 * @param opts - `contentVersion` filter + batch size (default 500).
 * @param opts.contentVersion
 * @param opts.batchSize
 * @returns Counts: `{ scanned, updated, skipped }`. `skipped` covers rows
 *   whose projection is unknown (caller MUST investigate).
 */
export async function runBatchRefresh(
  database: Kysely<DB>,
  table: string,
  opts: { contentVersion?: number; batchSize?: number } = {},
): Promise<{ scanned: number; updated: number; skipped: number }> {
  const tableName = asTableName(table,);
  const dynamic = database as unknown as Kysely<DynamicSchema>;
  const batchSize = opts.batchSize ?? 500;
  const contentVersion = opts.contentVersion;
  const projection = REGISTRY.get(tableName,);
  if (!projection) {
    return { scanned: 0, updated: 0, skipped: 0, };
  }

  let scanned = 0;
  let updated = 0;
  let skipped = 0;

  // Stream rows in batches with keyset pagination on `id` (the primary key,
  // hence a unique and stable ordering). OFFSET/LIMIT would skip or repeat
  // rows when the scanned set changes between pages.
  let cursor: string | undefined;
  for (;;) {
    const after = cursor;
    const rows = (await dynamic
      .selectFrom(tableName,)
      // record_hash must be selected: the per-row skip below compares the
      // stored hash against the freshly computed one. Omitting it made the
      // skip dead code and every refresh rewrote every row.
      .select(["id", "content_version", "record_hash", ...projectionColumns(projection,),],)
      .$if(contentVersion !== undefined, (qb,) => qb.where("content_version", "=", contentVersion,),)
      .$if(after !== undefined, (qb,) => qb.where("id", ">", after,),)
      .orderBy("id",)
      .limit(batchSize,)
      .execute()) as Array<
        & { id: string; content_version: number; record_hash?: string }
        & Record<string, unknown>
      >;

    if (rows.length === 0) { break; }
    scanned += rows.length;
    for (const row of rows) {
      const hash = computeRowHash(tableName, row,);
      if (!hash) {
        skipped++;
        continue;
      }

      if (row.record_hash === hash) { continue; }
      const result = await dynamic
        .updateTable(tableName,)
        .set({ record_hash: hash, },)
        .where("id", "=", row.id,)
        // Conditional on the observed hash: a writer that committed a new
        // body between the select and this update must keep its fresh hash
        // instead of receiving one computed from the stale body.
        .$if(row.record_hash != null, (qb,) => qb.where("record_hash", "=", row.record_hash!,),)
        .executeTakeFirst();

      if (Number(result.numUpdatedRows ?? 0,) > 0) { updated++; }
    }

    if (rows.length < batchSize) { break; }
    cursor = rows[rows.length - 1]!.id;
  }

  return { scanned, updated, skipped, };
}

/**
 * Flatten all registered projections into a single column set. The hash
 * helper reads via `getContentEnvelope`, which picks the right projection
 * per row's content_version; the SELECT just needs every column the registry
 * might reference across versions.
 * @param projection
 * @returns void
 */
function projectionColumns(projection: Map<number, ContentVersion>,): string[] {
  const seen = new Set<string>();
  for (const cv of projection.values()) {
    for (const col of cv.columns) { seen.add(col,); }
  }

  if (!seen.has("id",)) { seen.add("id",); }
  if (!seen.has("content_version",)) { seen.add("content_version",); }
  return [...seen,];
}

/**
 * Test seam: clear the registry. NOT FOR PRODUCTION.
 * @returns {void}
 */
export function __resetContentVersionRegistry(): void {
  REGISTRY.clear();
}

/**
 * Test seam: peek the registry. NOT FOR PRODUCTION.
 * @returns nested readonly map `table → (content_version → columns[])`.
 */
export function __peekContentVersionRegistry(): ReadonlyMap<string, ReadonlyMap<number, readonly string[]>> {
  const out = new Map<string, ReadonlyMap<number, readonly string[]>>();
  for (const [table, versions,] of REGISTRY) {
    out.set(table, new Map([...versions,].map(([v, cv,],) => [v, cv.columns,] as const),),);
  }

  return out;
}
