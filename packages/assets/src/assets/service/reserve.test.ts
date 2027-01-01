// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for `insertAssetReserved` (`reserve.ts`): the INSERT runs
 * inside the quota transaction, a hard-budget refusal rolls the row back,
 * a duplicate id propagates the constraint error with the original row
 * intact, and a dedupe no-op write skips the budget re-check.
 * Each test runs against its own in-memory DB so suites stay parallel-safe.
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { AssetType, StorageBudgetScope, StorageEvictionPolicy, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { StorageWriteRefusedError, } from "../../../../../src/federation/storage-quota";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import { insertInstanceStorageBudgets, insertUsers, } from "../../../../../src/test-utils/insert-helpers";
import { insertAssetReserved, } from "./reserve";

async function withDb(run: (db: Kysely<DB>,) => Promise<void>,): Promise<void> {
  const { db, sqlite, } = await createTestDb();
  try {
    await run(db,);
  } finally {
    sqlite.close();
  }
}

async function insertOwner(db: Kysely<DB>,): Promise<string> {
  const id = crypto.randomUUID();
  await insertUsers(db, `reserve-owner-${id}`, "Reserve Owner", { id, },);
  return id;
}

function assetValues(ownerId: string, id: string, sizeBytes: number, filename: string,) {
  return {
    id,
    owner_id: ownerId,
    filename,
    mime_type: "image/png",
    asset_type: AssetType.Image,
    size_bytes: sizeBytes,
    storage_path: `assets/${id}`,
  };
}

async function assetCount(db: Kysely<DB>,): Promise<number> {
  const rows = await db.selectFrom("assets",).select("id",).execute();
  return rows.length;
}

describe("insertAssetReserved", () => {
  test("inserts the asset row and reports one inserted row", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = crypto.randomUUID();

      const result = await insertAssetReserved(
        db,
        AssetType.Image,
        (executor,) =>
          executor.insertInto("assets",).values(assetValues(ownerId, assetId, 1024, "first.png",),).execute(),
      );

      expect(result.length,).toBe(1,);
      expect(Number(result[0]!.numInsertedOrUpdatedRows,),).toBe(1,);
      const stored = await db.selectFrom("assets",).selectAll()
        .where("id", "=", assetId,).executeTakeFirstOrThrow();

      expect(stored.owner_id,).toBe(ownerId,);
      expect(stored.filename,).toBe("first.png",);
      expect(stored.size_bytes,).toBe(1024,);
    },);
  });

  test("duplicate id rejects and leaves the original row intact", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = crypto.randomUUID();
      const insert = (executor: Kysely<DB>, filename: string,) =>
        executor.insertInto("assets",).values(assetValues(ownerId, assetId, 1024, filename,),).execute();

      await insertAssetReserved(db, AssetType.Image, (executor,) => insert(executor, "first.png",),);

      let caught: unknown = null;
      try {
        await insertAssetReserved(db, AssetType.Image, (executor,) => insert(executor, "second.png",),);
      } catch (error) {
        caught = error;
      }

      expect(caught,).toBeInstanceOf(Error,);
      expect((caught as Error).message,).toContain("UNIQUE constraint failed",);
      expect(await assetCount(db,),).toBe(1,);
      const stored = await db.selectFrom("assets",).selectAll()
        .where("id", "=", assetId,).executeTakeFirstOrThrow();

      expect(stored.filename,).toBe("first.png",);
    },);
  });

  test("hard budget refusal rolls back the inserted row", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      await insertInstanceStorageBudgets(db, {
        asset_class: StorageBudgetScope.Image,
        soft_limit_bytes: null,
        hard_limit_bytes: 1500,
        eviction_policy: StorageEvictionPolicy.OldestFirst,
      },);

      const firstId = crypto.randomUUID();
      const secondId = crypto.randomUUID();
      await insertAssetReserved(
        db,
        AssetType.Image,
        (executor,) =>
          executor.insertInto("assets",).values(assetValues(ownerId, firstId, 1024, "first.png",),).execute(),
      );

      let caught: unknown = null;
      try {
        await insertAssetReserved(
          db,
          AssetType.Image,
          (executor,) =>
            executor.insertInto("assets",).values(assetValues(ownerId, secondId, 1024, "second.png",),).execute(),
        );
      } catch (error) {
        caught = error;
      }

      expect(caught,).toBeInstanceOf(StorageWriteRefusedError,);
      expect(await assetCount(db,),).toBe(1,);
      const gone = await db.selectFrom("assets",).selectAll()
        .where("id", "=", secondId,).executeTakeFirst();

      expect(gone,).toBeUndefined();
    },);
  });

  test("dedupe no-op (zero rows written) skips the budget re-check", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = crypto.randomUUID();
      // Pre-existing row already over the (tiny) budget, inserted directly.
      await db.insertInto("assets",).values(assetValues(ownerId, assetId, 1024, "first.png",),).execute();
      await insertInstanceStorageBudgets(db, {
        asset_class: StorageBudgetScope.Image,
        soft_limit_bytes: null,
        hard_limit_bytes: 10,
        eviction_policy: StorageEvictionPolicy.OldestFirst,
      },);

      const result = await insertAssetReserved(db, AssetType.Image, (executor,) =>
        executor.insertInto("assets",)
          .values(assetValues(ownerId, assetId, 1024, "first.png",),)
          .onConflict((oc,) => oc.column("id",).doNothing())
          .execute(),);

      expect(Number(result[0]!.numInsertedOrUpdatedRows,),).toBe(0,);
      expect(await assetCount(db,),).toBe(1,);
    },);
  });

  test("a transaction handle runs the insert in the caller's transaction", async () => {
    await withDb(async (db,) => {
      const ownerId = await insertOwner(db,);
      const assetId = crypto.randomUUID();

      await db.transaction().execute(async (trx,) => {
        await insertAssetReserved(
          trx as unknown as Kysely<DB>,
          AssetType.Image,
          (executor,) =>
            executor.insertInto("assets",).values(assetValues(ownerId, assetId, 512, "tx.png",),).execute(),
        );
      },);

      const stored = await db.selectFrom("assets",).selectAll()
        .where("id", "=", assetId,).executeTakeFirst();

      expect(stored?.filename,).toBe("tx.png",);
    },);
  });
});
