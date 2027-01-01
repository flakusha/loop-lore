// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset lifecycle maintenance pass: archive old unreferenced assets, prune
 * archived assets past retention, remove unreferenced raw files on disk, and
 * run bounded oldest-first quota eviction for configured budgets.
 *
 * Referenced assets (a live `asset_links` row) are never archived, hard-deleted
 * or quota-evicted. Orphan file pruning only touches files under `raw/` that
 * no asset row references, and only after the grace window.
 */
import { type Kysely, } from "kysely";
import fs from "node:fs";
import path from "node:path";
import { StorageEvictionPolicy, } from "../db/enums";
import type { DB, } from "../db/schema";
import { runEvictionSweep, } from "../federation/storage-eviction";
import { readStorageUsage, } from "../federation/storage-usage";
import { toDate, } from "../utils/date";
import { deleteAsset, } from "./service";
import { resolveUploadDir, } from "./service/file-system";

const DAY_MS = 86_400_000;

/** Default age before an unreferenced asset is archived. */
const DEFAULT_ARCHIVE_AFTER_MS = 7 * DAY_MS;
/** Default retention after archive before hard deletion. */
const DEFAULT_DELETE_ARCHIVED_AFTER_MS = 30 * DAY_MS;
/** Default grace for untracked raw files before orphan pruning. */
const DEFAULT_ORPHAN_GRACE_MS = DAY_MS;
/** Default bounded candidate/eviction limit per pass. */
const DEFAULT_LIFECYCLE_LIMIT = 100;
/** Maximum raw entries inspected per pass while scanning for orphans. */
const MAX_ORPHAN_SCAN_ENTRIES = 10_000;

export interface AssetLifecycleOpts {
  database: Kysely<DB>;
  uploadDir: string;
  now?: number;
  dryRun?: boolean;
  archiveAfterMs?: number;
  deleteArchivedAfterMs?: number;
  orphanGraceMs?: number;
  limit?: number;
}

export interface AssetLifecycleSummary {
  dryRun: boolean;
  archived: string[];
  deleted: string[];
  orphans: string[];
  quotaEvicted: string[];
  quotaShortfallBytes: number;
}

function collectRawFiles(root: string,): { relative: string; absolute: string }[] {
  const rawRoot = path.join(root, "raw",);
  const files: { relative: string; absolute: string }[] = [];
  const stack = [rawRoot,];
  while (stack.length > 0 && files.length < MAX_ORPHAN_SCAN_ENTRIES) {
    const current = stack.pop();
    if (current === undefined) { break; }
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true, },);
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (files.length >= MAX_ORPHAN_SCAN_ENTRIES) { break; }
      const full = path.join(current, entry.name,);
      if (entry.isDirectory()) {
        stack.push(full,);
      } else if (entry.isFile()) {
        files.push({ relative: path.relative(root, full,).split(path.sep,).join("/",), absolute: full, },);
      }
    }
  }

  return files;
}

async function pruneOrphanRawFiles(
  opts: AssetLifecycleOpts,
  root: string,
  nowMs: number,
  references: Set<string>,
  summary: AssetLifecycleSummary,
): Promise<void> {
  const graceMs = opts.orphanGraceMs ?? DEFAULT_ORPHAN_GRACE_MS;
  for (const file of collectRawFiles(root,)) {
    if (references.has(file.relative,)) { continue; }
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(file.absolute,).mtimeMs;
    } catch {
      continue;
    }

    if (nowMs - mtimeMs < graceMs) { continue; }
    summary.orphans.push(file.relative,);
    if (!opts.dryRun) {
      try {
        fs.rmSync(file.absolute, { force: true, },);
      } catch { /* raced or unreadable; leave for the next pass */ }
    }
  }
}

async function archiveUnreferenced(
  database: Kysely<DB>,
  cutoffIso: string,
  nowIso: string,
  limit: number,
  dryRun: boolean,
  archived: string[],
): Promise<void> {
  const candidates = await database
    .selectFrom("assets",)
    .select("id",)
    .where("archived_at", "is", null,)
    .where("created_at", "<=", cutoffIso,)
    .where(({ not, exists, selectFrom, },) =>
      not(
        exists(
          selectFrom("asset_links",)
            .select("asset_links.asset_id",)
            .whereRef("asset_links.asset_id", "=", "assets.id",)
            .where("asset_links.archived_at", "is", null,),
        ),
      )
    )
    .orderBy("created_at", "asc",)
    .limit(limit,)
    .execute();

  if (candidates.length === 0) { return; }
  const ids = candidates.map((row,) => row.id);
  if (!dryRun) {
    await database
      .updateTable("assets",)
      .set({ archived_at: nowIso, },)
      .where("id", "in", ids,)
      .where("archived_at", "is", null,)
      .execute();
  }

  archived.push(...ids,);
}

async function deleteArchivedExpired(
  database: Kysely<DB>,
  uploadDir: string,
  cutoffIso: string,
  limit: number,
  dryRun: boolean,
  deleted: string[],
): Promise<void> {
  const candidates = await database
    .selectFrom("assets",)
    .select("id",)
    .where("archived_at", "is not", null,)
    .where("archived_at", "<=", cutoffIso,)
    .where(({ not, exists, selectFrom, },) =>
      not(
        exists(
          selectFrom("asset_links",)
            .select("asset_links.asset_id",)
            .whereRef("asset_links.asset_id", "=", "assets.id",)
            .where("asset_links.archived_at", "is", null,),
        ),
      )
    )
    .orderBy("archived_at", "asc",)
    .limit(limit,)
    .execute();

  for (const candidate of candidates) {
    if (dryRun) {
      deleted.push(candidate.id,);
      continue;
    }

    const removed = await deleteAsset({ database, assetId: candidate.id, uploadDir, },);
    if (removed) {
      deleted.push(candidate.id,);
    }
  }
}

async function evictConfiguredBudgets(
  opts: AssetLifecycleOpts,
  uploadDir: string,
  summary: AssetLifecycleSummary,
): Promise<void> {
  const budgets = await opts.database
    .selectFrom("instance_storage_budgets",)
    .select(["asset_class", "hard_limit_bytes",],)
    .where("hard_limit_bytes", "is not", null,)
    .where("eviction_policy", "=", StorageEvictionPolicy.OldestFirst,)
    .execute();

  const limit = opts.limit ?? DEFAULT_LIFECYCLE_LIMIT;
  for (const budget of budgets) {
    const hardLimit = budget.hard_limit_bytes;
    if (hardLimit === null) { continue; }
    const scope = budget.asset_class;
    const usage = await readStorageUsage({ database: opts.database, scope, },);
    const overBytes = usage.totalBytes - hardLimit;
    if (overBytes <= 0) { continue; }

    if (opts.dryRun) {
      summary.quotaShortfallBytes += overBytes;
      continue;
    }

    const sweep = await runEvictionSweep({
      database: opts.database,
      uploadDir,
      scope,
      neededBytes: overBytes,
      limit,
    },);

    summary.quotaEvicted.push(...sweep.evicted.map((entry,) => entry.assetId),);
    summary.quotaShortfallBytes += Math.max(0, overBytes - sweep.freedBytes,);
  }
}

/**
 * Run one asset lifecycle pass.
 * @param opts
 * @returns summary of archived/deleted/orphan/evicted ids (dry-run lists the
 *   candidates without mutating rows or files).
 */
export async function runAssetLifecycle(opts: AssetLifecycleOpts,): Promise<AssetLifecycleSummary> {
  const nowMs = opts.now ?? Date.now();
  const nowIso = toDate(nowMs,).toISOString();
  const limit = opts.limit ?? DEFAULT_LIFECYCLE_LIMIT;
  const root = resolveUploadDir(opts.uploadDir,);
  const summary: AssetLifecycleSummary = {
    dryRun: opts.dryRun === true,
    archived: [],
    deleted: [],
    orphans: [],
    quotaEvicted: [],
    quotaShortfallBytes: 0,
  };

  const archiveCutoff = toDate(nowMs - (opts.archiveAfterMs ?? DEFAULT_ARCHIVE_AFTER_MS),).toISOString();
  await archiveUnreferenced(opts.database, archiveCutoff, nowIso, limit, summary.dryRun, summary.archived,);

  const deleteCutoff = toDate(nowMs - (opts.deleteArchivedAfterMs ?? DEFAULT_DELETE_ARCHIVED_AFTER_MS),)
    .toISOString();

  await deleteArchivedExpired(
    opts.database,
    opts.uploadDir,
    deleteCutoff,
    limit,
    summary.dryRun,
    summary.deleted,
  );

  const rows = await opts.database.selectFrom("assets",).select(["storage_path", "thumbnail_path",],).execute();
  const references = new Set<string>();
  for (const row of rows) {
    references.add(row.storage_path.replaceAll("\\", "/",).replace(/^\.\//, "",),);
    if (row.thumbnail_path) { references.add(row.thumbnail_path.replaceAll("\\", "/",).replace(/^\.\//, "",),); }
  }

  await pruneOrphanRawFiles(opts, root, nowMs, references, summary,);
  await evictConfiguredBudgets(opts, root, summary,);
  return summary;
}
