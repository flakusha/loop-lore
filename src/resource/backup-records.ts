// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/resource/backup-records.ts — stored backup-record lifecycle helpers.
//
// The backup payload lives in the `backup_records` row (there is no separate
// remote object store), so a stored backup object is deleted by deleting its
// row. Kept out of external-storage.ts so that cohesive storage service stays
// under its file-size budget.

import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";

/** Outcome of an owner-scoped backup delete. */
export interface OwnerDeleteResult {
  deleted: boolean;
  reason: string;
}

/**
 * Owner-scoped delete of one stored backup object. A failed delete throws
 * rather than reporting success, so the caller never sees a silent orphan;
 * non-owners get deleted:false (the route maps this to 403).
 * @throws {Error} when the row matched but was not deleted
 */
export async function deleteBackupForOwner(
  db: Kysely<DB>,
  ownerId: string,
  backupId: string,
): Promise<OwnerDeleteResult> {
  const row = await db
    .selectFrom("backup_records",)
    .select(["id", "owner_id",],)
    .where("id", "=", backupId,)
    .executeTakeFirst();

  if (!row) { return { deleted: false, reason: "backup not found", }; }
  if (row.owner_id !== ownerId) { return { deleted: false, reason: "not owner", }; }

  const result = await db
    .deleteFrom("backup_records",)
    .where("id", "=", backupId,)
    .where("owner_id", "=", ownerId,)
    .executeTakeFirst();

  if (Number(result.numDeletedRows ?? 0n,) !== 1) {
    throw new Error(`Backup "${backupId}" could not be deleted`,);
  }

  return { deleted: true, reason: "deleted", };
}
