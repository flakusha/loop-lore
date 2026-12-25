// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage tests for `insertAssetReserved` (assets/service/reserve.ts).
 *
 * Contract: the INSERT runs inside a transaction that takes SQLite's write
 * lock before the budget re-read, so the row is counted in the usage the
 * quota check sees. A hard-limit refusal throws StorageWriteRefusedError
 * inside the transaction, rolling the row back. A zero-row insert (a
 * conflict loser via onConflict do-nothing) skips the quota check entirely.
 * No budget row for a scope means unlimited (federation off by default);
 * memory assets are governed by the total budget only.
 */
import { expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { AssetType, StorageBudgetScope, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { QUOTA_EXCEEDED_ERROR_CODE, StorageWriteRefusedError, } from "../../../../../src/federation/storage-quota";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import { insertAssets, insertInstanceStorageBudgets, insertUsers, } from "../../../../../src/test-utils/insert-helpers";
import { insertAssetReserved, } from "./reserve";

interface AssetValuesSeed {
  id: string;
  owner_id: string;
  filename?: string;
  mime_type: string;
  asset_type: AssetType;
  size_bytes: number;
  storage_path: string;
}

function assetValues(
  ownerId: string,
  overrides: Partial<Pick<AssetValuesSeed, "id" | "filename" | "asset_type" | "size_bytes">> = {},
): AssetValuesSeed {
  return {
    id: crypto.randomUUID(),
    owner_id: ownerId,
    filename: "quota.png",
    mime_type: "image/png",
    asset_type: AssetType.Image,
    size_bytes: 10,
    storage_path: `raw/${crypto.randomUUID()}.png`,
    ...overrides,
  };
}

const insertAsset = (values: AssetValuesSeed,) => (executor: Kysely<DB>,) =>
  executor.insertInto("assets",).values(values as never,).execute();

const refusedOrNull = (pending: Promise<unknown>,): Promise<unknown> =>
  pending.then(() => null).catch((error: unknown,) => error);

test("insertAssetReserved inserts the row in its own transaction; the row is readable afterwards", async () => {
  const { db, sqlite, } = await createTestDb();
  try {
    await insertUsers(db, "quota-owner", "Quota Owner",);
    const ownerId = (await db.selectFrom("users",).select("id",)
      .where("username", "=", "quota-owner",).executeTakeFirstOrThrow()).id;

    const values = assetValues(ownerId,);
    const result = await insertAssetReserved(db, AssetType.Image, insertAsset(values,),);

    expect(result.length,).toBe(1,);
    expect(Number(result[0]!.numInsertedOrUpdatedRows,),).toBe(1,);

    const stored = await db.selectFrom("assets",).selectAll().executeTakeFirstOrThrow();
    expect(stored.id,).toBe(values.id,);
    expect(stored.owner_id,).toBe(ownerId,);
    expect(stored.filename,).toBe("quota.png",);
    expect(stored.mime_type,).toBe("image/png",);
    expect(stored.asset_type,).toBe(AssetType.Image,);
    expect(stored.size_bytes,).toBe(10,);
  } finally {
    sqlite.close();
  }
});

test("insertAssetReserved propagates insert failures (missing required field, FK violation, duplicate id) and leaves no partial row", async () => {
  const { db, sqlite, } = await createTestDb();
  try {
    await insertUsers(db, "quota-owner", "Quota Owner",);
    const ownerId = (await db.selectFrom("users",).select("id",)
      .where("username", "=", "quota-owner",).executeTakeFirstOrThrow()).id;

    // Missing required field: filename is NOT NULL.
    await expect(
      insertAssetReserved(db, AssetType.Image, insertAsset(assetValues(ownerId, { filename: undefined, },),),),
    )
      .rejects.toThrow();

    // FK violation: the owner does not exist.
    await expect(insertAssetReserved(db, AssetType.Image, insertAsset(assetValues(crypto.randomUUID(),),),),)
      .rejects.toThrow();

    // Duplicate primary key: the loser throws, the winner's row survives.
    const fixedId = crypto.randomUUID();
    await insertAssets(db, ownerId, "winner.png", "image/png", AssetType.Image, 5, "raw/winner.png", { id: fixedId, },);
    await expect(insertAssetReserved(db, AssetType.Image, insertAsset(assetValues(ownerId, { id: fixedId, },),),),)
      .rejects.toThrow();

    const rows = await db.selectFrom("assets",).select(["id", "filename",],).execute();
    expect(rows.length,).toBe(1,);
    expect(rows[0]?.filename,).toBe("winner.png",);
  } finally {
    sqlite.close();
  }
});

test("insertAssetReserved skips the quota check for a zero-row conflict insert", async () => {
  const { db, sqlite, } = await createTestDb();
  try {
    await insertUsers(db, "quota-owner", "Quota Owner",);
    const ownerId = (await db.selectFrom("users",).select("id",)
      .where("username", "=", "quota-owner",).executeTakeFirstOrThrow()).id;

    // A budget so tight that ANY real insert would be refused.
    await insertInstanceStorageBudgets(db, { asset_class: StorageBudgetScope.Image, hard_limit_bytes: 10, },);

    const fixedId = crypto.randomUUID();
    await insertAssets(db, ownerId, "winner.png", "image/png", AssetType.Image, 100, "raw/winner.png", {
      id: fixedId,
    },);

    // The conflict loser inserts 0 rows, so the budget gate must not run
    // (create.ts's dedupe race depends on this handing back cleanly).
    const result = await insertAssetReserved(
      db,
      AssetType.Image,
      (executor,) =>
        executor.insertInto("assets",).values(assetValues(ownerId, { id: fixedId, },) as never,)
          .onConflict((oc,) => oc.column("id",).doNothing()).execute(),
    );

    expect(result.length,).toBe(1,);
    expect(Number(result[0]!.numInsertedOrUpdatedRows,),).toBe(0,);

    // Only the seeded winner is stored — no refusal was raised.
    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(1,);
  } finally {
    sqlite.close();
  }
});

test("insertAssetReserved refuses an insert past the hard limit and rolls the row back", async () => {
  const { db, sqlite, } = await createTestDb();
  try {
    await insertUsers(db, "quota-owner", "Quota Owner",);
    const ownerId = (await db.selectFrom("users",).select("id",)
      .where("username", "=", "quota-owner",).executeTakeFirstOrThrow()).id;

    await insertInstanceStorageBudgets(db, { asset_class: StorageBudgetScope.Image, hard_limit_bytes: 10, },);

    const error = await refusedOrNull(
      insertAssetReserved(db, AssetType.Image, insertAsset(assetValues(ownerId, { size_bytes: 100, },),),),
    );

    expect(error,).toBeInstanceOf(StorageWriteRefusedError,);
    const refused = error as StorageWriteRefusedError;
    expect(refused.errorCode,).toBe(QUOTA_EXCEEDED_ERROR_CODE,);
    expect(refused.scope,).toBe(StorageBudgetScope.Image,);
    expect(refused.limitBytes,).toBe(10,);
    expect(refused.wouldUseBytes,).toBe(100,);

    // The row never committed.
    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(0,);
  } finally {
    sqlite.close();
  }
});

test("insertAssetReserved governs memory assets by the total budget", async () => {
  const { db, sqlite, } = await createTestDb();
  try {
    await insertUsers(db, "quota-owner", "Quota Owner",);
    const ownerId = (await db.selectFrom("users",).select("id",)
      .where("username", "=", "quota-owner",).executeTakeFirstOrThrow()).id;

    await insertInstanceStorageBudgets(db, { asset_class: StorageBudgetScope.Total, hard_limit_bytes: 10, },);

    const error = await refusedOrNull(insertAssetReserved(
      db,
      AssetType.Memory,
      insertAsset(assetValues(ownerId, { asset_type: AssetType.Memory, size_bytes: 100, },),),
    ),);

    expect(error,).toBeInstanceOf(StorageWriteRefusedError,);
    expect((error as StorageWriteRefusedError).scope,).toBe(StorageBudgetScope.Total,);
    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(0,);
  } finally {
    sqlite.close();
  }
});

test("insertAssetReserved ignores budgets that do not govern the asset class", async () => {
  const { db, sqlite, } = await createTestDb();
  try {
    await insertUsers(db, "quota-owner", "Quota Owner",);
    const ownerId = (await db.selectFrom("users",).select("id",)
      .where("username", "=", "quota-owner",).executeTakeFirstOrThrow()).id;

    // A tight budget on an unrelated class must not refuse this insert.
    await insertInstanceStorageBudgets(db, { asset_class: StorageBudgetScope.Other, hard_limit_bytes: 10, },);

    const values = assetValues(ownerId, { size_bytes: 100, },);
    const result = await insertAssetReserved(db, AssetType.Image, insertAsset(values,),);

    expect(Number(result[0]!.numInsertedOrUpdatedRows,),).toBe(1,);
    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(1,);
  } finally {
    sqlite.close();
  }
});

test("insertAssetReserved on a caller transaction runs in it: a refusal rolls back the whole caller transaction", async () => {
  const { db, sqlite, } = await createTestDb();
  try {
    await insertUsers(db, "quota-owner", "Quota Owner",);
    const ownerId = (await db.selectFrom("users",).select("id",)
      .where("username", "=", "quota-owner",).executeTakeFirstOrThrow()).id;

    await insertInstanceStorageBudgets(db, { asset_class: StorageBudgetScope.Image, hard_limit_bytes: 10, },);

    const within = insertAsset(assetValues(ownerId,),);
    const over = insertAsset(assetValues(ownerId, { size_bytes: 100, },),);

    await expect(
      db.transaction().execute(async (trx,) => {
        const handle = trx as unknown as Kysely<DB>;
        await insertAssetReserved(handle, AssetType.Image, within,);
        await insertAssetReserved(handle, AssetType.Image, over,);
      },),
    ).rejects.toThrow(StorageWriteRefusedError,);

    // The within-budget insert was part of the caller's transaction and is
    // rolled back together with the refused one.
    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(0,);
  } finally {
    sqlite.close();
  }
});
