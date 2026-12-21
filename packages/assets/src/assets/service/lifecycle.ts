// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset Service — lifecycle: archive flag, orphan prune, bounded quota eviction.
 *
 * An asset is COLLECTABLE when no live (`archived_at IS NULL`) `asset_links`
 * row references it AND it is either archived or older than the grace window.
 * The live-link veto is re-checked right before every delete, so a link that
 * appears between the candidate query and the delete still wins.
 */
import { toDate, } from "@loop-lore/core/utils/date";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../../../src/db/schema";
import { getChildLogger, } from "../../../../../src/logger";
import { deleteAsset, hasLiveLink, } from "./delete";

/** Result of a prune or eviction sweep. */
export interface AssetLifecycleSweepResult {
  /** Asset ids the sweep selected as collectable (deleted unless dry-run). */
  ids: string[];
  /** Assets actually deleted. */
  deleted: number;
  /** Bytes reclaimed by the deletes. */
  freedBytes: number;
}

/** Shared options for the lifecycle sweeps. */
export interface AssetLifecycleSweepOpts {
  database: Kysely<DB>;
  uploadDir: string;
  /** Preview only: select and report, never delete. */
  dryRun?: boolean;
  /** Age an unarchived, unreferenced asset must reach before collection. */
  graceMs?: number;
  /** Clock seam for tests. */
  now?: number;
}

const DEFAULT_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** SQLite `datetime('now')` text form, matching `assets.created_at`. */
function sqliteTimestamp(epochMs: number,): string {
  return toDate(epochMs,).toISOString().slice(0, 19,).replace("T", " ",);
}

/**
 * Archive or unarchive one asset. Owner-scoped: a different owner gets the
 * same false answer as a missing id.
 * @param database
 * @param opts.assetId - asset to update
 * @param opts.ownerId - authenticated caller
 * @param opts.archived - true sets `archived_at`, false clears it
 * @returns true when a row was updated.
 */
export async function setAssetArchived(
  database: Kysely<DB>,
  opts: { assetId: string; ownerId: string; archived: boolean },
): Promise<boolean> {
  const result = await database
    .updateTable("assets",)
    .set({ archived_at: opts.archived ? new Date().toISOString() : null, },)
    .where("id", "=", opts.assetId,)
    .where("owner_id", "=", opts.ownerId,)
    .executeTakeFirst();

  return Number(result.numUpdatedRows ?? 0,) > 0;
}

/**
 * Collectable assets, oldest first. Excludes anything with a live link and
 * anything neither archived nor past the grace window.
 * @param database
 * @param graceCutoff - SQLite timestamp; unarchived assets at or before it qualify
 */
function collectableAssets(database: Kysely<DB>, graceCutoff: string,) {
  const query = database
    .selectFrom("assets",)
    .select(["id", "owner_id", "size_bytes", "created_at", "archived_at",],)
    .where((eb,) =>
      eb.not(
        eb.exists(
          eb.selectFrom("asset_links",)
            .select("asset_links.asset_id",)
            .whereRef("asset_links.asset_id", "=", "assets.id",)
            .where("asset_links.archived_at", "is", null,),
        ),
      )
    )
    .where((eb,) => eb.or([eb("assets.archived_at", "is not", null,), eb("assets.created_at", "<=", graceCutoff,),],))
    .orderBy("assets.created_at", "asc",);

  return query;
}

/**
 * Delete the selected assets, re-checking the live-link veto per row.
 * @returns ids deleted and bytes reclaimed.
 */
async function deleteCollectable(
  opts: AssetLifecycleSweepOpts,
  rows: { id: string; owner_id: string; size_bytes: number }[],
): Promise<{ deleted: number; freedBytes: number }> {
  const log = getChildLogger("assets/service/lifecycle",);
  let deleted = 0;
  let freedBytes = 0;
  for (const row of rows) {
    if (await hasLiveLink(opts.database, row.id,)) { continue; }
    if (await deleteAsset({ database: opts.database, assetId: row.id, uploadDir: opts.uploadDir, },)) {
      deleted++;
      freedBytes += row.size_bytes;
    } else {
      log?.warn("asset lifecycle delete skipped: row vanished", { assetId: row.id, },);
    }
  }

  return { deleted, freedBytes, };
}

/**
 * Orphan prune: collect assets with no live link that are archived or past
 * the grace window. Dry-run reports the same candidate set without deleting.
 * @param opts - database, upload dir, dry-run/grace/clock seams
 * @returns selected ids plus deleted count and reclaimed bytes.
 */
export async function pruneOrphanAssets(opts: AssetLifecycleSweepOpts,): Promise<AssetLifecycleSweepResult> {
  const now = opts.now ?? Date.now();
  const graceCutoff = sqliteTimestamp(now - (opts.graceMs ?? DEFAULT_GRACE_MS),);
  const rows = await collectableAssets(opts.database, graceCutoff,).execute();
  const ids = rows.map((row,) => row.id);
  if (opts.dryRun === true) { return { ids, deleted: 0, freedBytes: 0, }; }
  const { deleted, freedBytes, } = await deleteCollectable(opts, rows,);
  return { ids, deleted, freedBytes, };
}

/**
 * Bounded quota eviction: when stored asset bytes exceed `maxBytes`, evict
 * collectable assets oldest-first, at most `maxEvictions` per sweep. A live
 * link always vetoes eviction; archived assets are preferred only through the
 * oldest-first order.
 * @param opts
 * @param opts.maxBytes - byte cap; 0 or negative disables eviction
 * @param opts.maxEvictions - upper bound on assets deleted by this sweep
 * @returns evicted ids plus deleted count and reclaimed bytes.
 */
export async function evictAssetsOverQuota(
  opts: AssetLifecycleSweepOpts & { maxBytes: number; maxEvictions?: number },
): Promise<AssetLifecycleSweepResult> {
  if (opts.maxBytes <= 0) { return { ids: [], deleted: 0, freedBytes: 0, }; }

  const totalRow = await opts.database
    .selectFrom("assets",)
    .select((eb,) => eb.fn.sum("size_bytes",).as("total",))
    .executeTakeFirst();

  let totalBytes = Number(totalRow?.total ?? 0,);
  if (totalBytes <= opts.maxBytes) { return { ids: [], deleted: 0, freedBytes: 0, }; }

  const now = opts.now ?? Date.now();
  const graceCutoff = sqliteTimestamp(now - (opts.graceMs ?? DEFAULT_GRACE_MS),);
  // Deletions are bounded by maxEvictions; the candidate scan is not, because
  // a live-link veto on the oldest row must not starve the sweep.
  const maxEvictions = Math.max(1, opts.maxEvictions ?? 100,);
  const rows = await collectableAssets(opts.database, graceCutoff,).execute();

  const ids: string[] = [];
  let deleted = 0;
  let freedBytes = 0;
  for (const row of rows) {
    if (ids.length >= maxEvictions || totalBytes - freedBytes <= opts.maxBytes) { break; }
    if (await hasLiveLink(opts.database, row.id,)) { continue; }
    ids.push(row.id,);
    if (opts.dryRun === true) {
      freedBytes += row.size_bytes;
      continue;
    }

    if (await deleteAsset({ database: opts.database, assetId: row.id, uploadDir: opts.uploadDir, },)) {
      deleted++;
      freedBytes += row.size_bytes;
    }
  }

  return { ids, deleted, freedBytes, };
}

/** Re-exported for the route layer's ownership checks. */
export { hasLiveLink, };
