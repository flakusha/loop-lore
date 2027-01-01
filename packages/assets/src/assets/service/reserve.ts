// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset Service — atomic storage-quota reservation for asset INSERTs.
 */
import type { InsertResult, Kysely, } from "kysely";
import { AssetType, StorageBudgetScope, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { createInstanceLock, } from "../../../../../src/utils/instance-lock";

/**
 * Serializes the reservation transactions in this process: they share one
 * SQLite connection, so overlapping transactions would collide. Cross-process
 * safety does not come from this lock: SQLite admits one writer, and the
 * INSERT takes the write lock before the quota re-read, so a second process
 * cannot insert in between.
 */
const assetWriteLock = createInstanceLock();

/** Budget scope governing an asset class; mirrors the private map in
 * `src/federation/storage-usage.ts` (memory assets are instance-total only). */
function budgetScopeForAssetType(assetType: AssetType,): StorageBudgetScope {
  return assetType === AssetType.Memory ? StorageBudgetScope.Total : assetType;
}

/**
 * Re-read the budget after the asset row was inserted: the row is already part
 * of `readStorageUsage`, so no incoming bytes are added. Runs inside the same
 * transaction as the INSERT, whose write lock serializes concurrent writers.
 * @param opts
 * @param opts.database - Executor holding the just-inserted row
 * @param opts.assetType - Asset class of that row
 * @throws {StorageWriteRefusedError} when the committed total would exceed a hard limit
 */
async function assertInsertedAssetWithinBudget(opts: {
  database: Kysely<DB>;
  assetType: AssetType;
},): Promise<void> {
  const { readStorageBudget, readStorageUsage, } = await import("../../../../../src/federation/storage-usage");
  const { QUOTA_EXCEEDED_ERROR_CODE, StorageWriteRefusedError, } = await import(
    "../../../../../src/federation/storage-quota"
  );

  const scopes = [budgetScopeForAssetType(opts.assetType,), StorageBudgetScope.Total,];
  for (const scope of new Set(scopes,)) {
    const budget = await readStorageBudget({ database: opts.database, scope, },);
    if (budget === null || budget.hardLimitBytes === null) { continue; }
    const usage = await readStorageUsage({ database: opts.database, scope, },);
    if (usage.totalBytes <= budget.hardLimitBytes) { continue; }
    throw new StorageWriteRefusedError("storage quota exceeded", {
      errorCode: QUOTA_EXCEEDED_ERROR_CODE,
      scope,
      limitBytes: budget.hardLimitBytes,
      wouldUseBytes: usage.totalBytes,
    },);
  }
}

/**
 * Run one asset INSERT as an atomic quota reservation: the row is inserted
 * first (taking SQLite’s write lock), then the budget is re-read with that row
 * counted, so no concurrent writer can slip between the two. A refusal throws
 * inside the transaction, rolling the row back; the caller then drops the file
 * it wrote.
 * @param database - DB handle; a transaction handle runs in the caller’s tx
 * @param assetType - Asset class of the row
 * @param insert - INSERT to run, given the executor to use
 * @returns the INSERT result
 */
export async function insertAssetReserved(
  database: Kysely<DB>,
  assetType: AssetType,
  insert: (executor: Kysely<DB>,) => Promise<InsertResult[]>,
): Promise<InsertResult[]> {
  const run = async (executor: Kysely<DB>,): Promise<InsertResult[]> => {
    const result = await insert(executor,);
    const stored = result.length > 0 && Number(result[0]!.numInsertedOrUpdatedRows,) > 0;
    if (stored) { await assertInsertedAssetWithinBudget({ database: executor, assetType, },); }
    return result;
  };

  if (database.isTransaction) { return run(database,); }
  return assetWriteLock.withLock(
    "asset-insert",
    () => database.transaction().execute((trx,) => run(trx as unknown as Kysely<DB>,)),
  );
}
