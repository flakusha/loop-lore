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
 * Owner-scoped existence probe: a foreign id answers exactly like a missing
 * one, so a route can return 404 without ever learning that the id exists.
 */
export async function backupExistsForOwner(
  db: Kysely<DB>,
  ownerId: string,
  backupId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom("backup_records",)
    .select("id",)
    .where("id", "=", backupId,)
    .where("owner_id", "=", ownerId,)
    .executeTakeFirst();

  return row !== undefined;
}

/**
 * Owner-scoped delete of one stored backup object. A failed delete throws
 * rather than reporting success, so the caller never sees a silent orphan;
 * a foreign id is reported exactly like an unknown one (the route maps both
 * to 404).
 * @throws {Error} when the row matched but was not deleted
 */
export async function deleteBackupForOwner(
  db: Kysely<DB>,
  ownerId: string,
  backupId: string,
): Promise<OwnerDeleteResult> {
  if (!(await backupExistsForOwner(db, ownerId, backupId,))) {
    return { deleted: false, reason: "backup not found", };
  }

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
