// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/resource/asset-backup-cleanup.ts — asset-scoped backup cancellation.
//
// Asset-upload backups live in backup_records (resource_type='asset') with the
// asset id in the payload JSON. Deleting an asset must cancel a schedule that
// has not run yet and remove the rows already stored. The serialized write
// chain lives in external-storage.ts; awaitPendingBackupWrites drains it.

import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { safeJsonParse, } from "../utils";
import { awaitPendingBackupWrites, } from "./external-storage";

// Assets deleted this process: a backup scheduled for one must not persist.
// Bounded FIFO because asset ids are UUIDs and never reused.
const cancelledAssetBackups = new Set<string>();
const CANCELLED_ASSET_BACKUPS_MAX = 1024;

/** Cancel scheduled asset backups for a deleted asset (in-process). */
export function cancelAssetBackups(assetId: string,): void {
  cancelledAssetBackups.add(assetId,);
  if (cancelledAssetBackups.size > CANCELLED_ASSET_BACKUPS_MAX) {
    const oldest = cancelledAssetBackups.values().next().value;
    if (oldest !== undefined) { cancelledAssetBackups.delete(oldest,); }
  }
}

/** Whether a deleted asset's scheduled backups are cancelled. */
export function isAssetBackupCancelled(assetId: string,): boolean {
  return cancelledAssetBackups.has(assetId,);
}

/** Test isolation: forget every cancelled asset. */
export function resetAssetBackupCancellations(): void {
  cancelledAssetBackups.clear();
}

/**
 * Drop every stored backup for one asset. Parses the payload instead of
 * matching JSON text, so key order or nesting cannot hide a row. Call after
 * cancelAssetBackups + awaitPendingBackupWrites.
 * @returns number of deleted backup rows
 */
export async function deleteAssetBackups(db: Kysely<DB>, ownerId: string, assetId: string,): Promise<number> {
  const rows = await db
    .selectFrom("backup_records",)
    .select(["id", "payload",],)
    .where("resource_type", "=", "asset",)
    .where("owner_id", "=", ownerId,)
    .execute();

  const ids = rows
    .filter((row,) => {
      const parsed = safeJsonParse<{ assetId?: unknown }>(row.payload,);
      return parsed.ok && parsed.value?.assetId === assetId;
    },)
    .map((row,) => row.id);

  if (ids.length === 0) { return 0; }
  const deleted = await db.deleteFrom("backup_records",).where("id", "in", ids,).executeTakeFirst();
  return Number(deleted.numDeletedRows ?? 0n,);
}

/**
 * Full asset-backup discard for one asset: cancel a pending schedule, drain
 * the serialized write chain so an in-flight backup lands, then remove the
 * stored rows. Callers use it instead of hand-sequencing the three helpers.
 * @param db - Kysely handle
 * @param ownerId - asset owner (backup rows are owner-scoped)
 * @param assetId - asset whose backups are discarded
 * @returns number of deleted backup rows
 */
export async function discardAssetBackups(db: Kysely<DB>, ownerId: string, assetId: string,): Promise<number> {
  cancelAssetBackups(assetId,);
  await awaitPendingBackupWrites();
  return deleteAssetBackups(db, ownerId, assetId,);
}
