// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for assets/service/delete.ts — record + file + link cascade.
 */

import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { AssetAlphaStatus, AssetLinkEntity, TransformContext, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { MATTING_SOURCE_LABEL, } from "../../../../../src/generation/matting/service";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import { insertAssetLinks, insertAssets, insertUsers, } from "../../../../../src/test-utils/insert-helpers";
import { deleteAsset, hasLiveLink, } from "./delete";

const ASSET_ID = "c1a2b3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const STORAGE_PATH = "raw/c1/a2/c1a2b3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d.png";
const OWNER = "delete-owner";

async function seedWithFile(db: Kysely<DB>, uploadDir: string,): Promise<void> {
  await insertUsers(db, OWNER, "Delete Owner",);
  const owner = await db.selectFrom("users",).select("id",).where("username", "=", OWNER,).executeTakeFirstOrThrow();
  await insertAssets(
    db,
    owner.id,
    "doomed.png",
    "image/png",
    "image" as never,
    8,
    STORAGE_PATH,
    { id: ASSET_ID as never, },
  );

  await insertAssetLinks(db, ASSET_ID, "character", "char-1",);
  const fileDir = join(uploadDir, "raw", "c1", "a2",);
  mkdirSync(fileDir, { recursive: true, },);
  writeFileSync(join(uploadDir, STORAGE_PATH,), "PNGDATA",);
}

describe("deleteAsset", () => {
  test("returns false for a missing asset and touches nothing", async () => {
    const { db, sqlite, } = await createTestDb();
    const uploadDir = mkdtempSync(join(tmpdir(), "ll-asset-del-",),);
    try {
      expect(await deleteAsset({ database: db, assetId: "ghost", uploadDir, },),).toBe(false,);
    } finally {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
    }
  });

  test("deletes the file, the links, and the record; returns true", async () => {
    const { db, sqlite, } = await createTestDb();
    const uploadDir = mkdtempSync(join(tmpdir(), "ll-asset-del-",),);
    try {
      await seedWithFile(db, uploadDir,);
      expect(existsSync(join(uploadDir, STORAGE_PATH,),),).toBe(true,);

      const result = await deleteAsset({ database: db, assetId: ASSET_ID, uploadDir, },);
      expect(result,).toBe(true,);

      expect(existsSync(join(uploadDir, STORAGE_PATH,),),).toBe(false,);
      const links = await db.selectFrom("asset_links",).selectAll().where("asset_id", "=", ASSET_ID,).execute();
      expect(links,).toEqual([],);
      const record = await db.selectFrom("assets",).selectAll().where("id", "=", ASSET_ID,).executeTakeFirst();
      expect(record,).toBeUndefined();
    } finally {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
    }
  });

  test("succeeds even when the backing file is already gone", async () => {
    const { db, sqlite, } = await createTestDb();
    const uploadDir = mkdtempSync(join(tmpdir(), "ll-asset-del-",),);
    try {
      await insertUsers(db, OWNER, "Delete Owner",);
      const owner = await db.selectFrom("users",).select("id",).where("username", "=", OWNER,)
        .executeTakeFirstOrThrow();

      await insertAssets(
        db,
        owner.id,
        "ghosted.png",
        "image/png",
        "image" as never,
        8,
        "raw/ff/ee/missing.png",
        { id: ASSET_ID as never, },
      );

      expect(existsSync(join(uploadDir, "raw",),),).toBe(false,);

      expect(await deleteAsset({ database: db, assetId: ASSET_ID, uploadDir, },),).toBe(true,);
      const record = await db.selectFrom("assets",).selectAll().where("id", "=", ASSET_ID,).executeTakeFirst();
      expect(record,).toBeUndefined();
    } finally {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
    }
  });

  test("reverts a matted derivative's source asset back to raw", async () => {
    const { db, sqlite, } = await createTestDb();
    const uploadDir = mkdtempSync(join(tmpdir(), "ll-asset-del-",),);
    try {
      await insertUsers(db, OWNER, "Delete Owner",);
      const owner = await db.selectFrom("users",).select("id",).where("username", "=", OWNER,)
        .executeTakeFirstOrThrow();

      const sourceId = "00000000-0000-4000-8000-0000000000a1";
      const derivativeId = "00000000-0000-4000-8000-0000000000a2";
      await insertAssets(db, owner.id, "source.png", "image/png", "image" as never, 8, "raw/00/source.png", {
        id: sourceId as never,
        alpha_status: AssetAlphaStatus.Raw,
      },);

      await insertAssets(db, owner.id, "matted.png", "image/png", "image" as never, 8, "raw/00/matted.png", {
        id: derivativeId as never,
        alpha_status: AssetAlphaStatus.Matted,
      },);

      await insertAssetLinks(db, derivativeId, AssetLinkEntity.Asset, sourceId, {
        label: MATTING_SOURCE_LABEL,
      },);

      expect(await deleteAsset({ database: db, assetId: derivativeId, uploadDir, },),).toBe(true,);

      const source = await db.selectFrom("assets",).selectAll().where("id", "=", sourceId,).executeTakeFirst();
      expect(source,).toBeDefined();
      expect(source?.alpha_status,).toBe(AssetAlphaStatus.Raw,);
    } finally {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
    }
  });

  test("recursively deletes derivatives linking to the deleted asset", async () => {
    const { db, sqlite, } = await createTestDb();
    const uploadDir = mkdtempSync(join(tmpdir(), "ll-asset-del-",),);
    try {
      await insertUsers(db, OWNER, "Delete Owner",);
      const owner = await db.selectFrom("users",).select("id",).where("username", "=", OWNER,)
        .executeTakeFirstOrThrow();

      const parentId = "00000000-0000-4000-8000-0000000000b1";
      const childId = "00000000-0000-4000-8000-0000000000b2";
      await insertAssets(db, owner.id, "parent.png", "image/png", "image" as never, 8, "raw/00/parent.png", {
        id: parentId as never,
      },);

      await insertAssets(db, owner.id, "child.png", "image/png", "image" as never, 8, "raw/00/child.png", {
        id: childId as never,
      },);

      await insertAssetLinks(db, childId, AssetLinkEntity.Asset, parentId,);

      expect(await deleteAsset({ database: db, assetId: parentId, uploadDir, },),).toBe(true,);

      const child = await db.selectFrom("assets",).selectAll().where("id", "=", childId,).executeTakeFirst();
      expect(child,).toBeUndefined();
    } finally {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
    }
  });

  test("skips a derivative that still carries a live link", async () => {
    const { db, sqlite, } = await createTestDb();
    const uploadDir = mkdtempSync(join(tmpdir(), "ll-asset-del-",),);
    try {
      await insertUsers(db, OWNER, "Delete Owner",);
      const owner = await db.selectFrom("users",).select("id",).where("username", "=", OWNER,)
        .executeTakeFirstOrThrow();

      const parentId = "00000000-0000-4000-8000-0000000000c1";
      const childId = "00000000-0000-4000-8000-0000000000c2";
      await insertAssets(db, owner.id, "parent.png", "image/png", "image" as never, 8, "raw/00/p-live.png", {
        id: parentId as never,
      },);

      await insertAssets(db, owner.id, "child.png", "image/png", "image" as never, 8, "raw/00/c-live.png", {
        id: childId as never,
      },);

      await insertAssetLinks(db, childId, AssetLinkEntity.Asset, parentId,);
      await insertAssetLinks(db, childId, AssetLinkEntity.Message, "msg-live",);

      expect(await deleteAsset({ database: db, assetId: parentId, uploadDir, },),).toBe(true,);

      const child = await db.selectFrom("assets",).selectAll().where("id", "=", childId,).executeTakeFirst();
      expect(child,).toBeDefined();
      expect(await hasLiveLink(db, childId,),).toBe(true,);
    } finally {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
    }
  });

  test("removes every FK-dependent row: links, transforms, shares, avatar back-refs", async () => {
    // Regression for DELETE /api/assets/:id 500 (FOREIGN KEY constraint
    // failed): a fresh image always carries an asset_transforms row (created
    // by createAsset -> seedBaseTransform), and asset_shares plus the
    // nullable actors/characters/personas.avatar_asset_id back-refs have NO
    // ACTION FKs — the assets delete only succeeds when all of them are
    // cleaned inside the same transaction.
    const { db, sqlite, } = await createTestDb();
    const uploadDir = mkdtempSync(join(tmpdir(), "ll-asset-del-",),);
    try {
      await insertUsers(db, OWNER, "Delete Owner",);
      const owner = await db.selectFrom("users",).select("id",).where("username", "=", OWNER,)
        .executeTakeFirstOrThrow();

      await insertAssets(
        db,
        owner.id,
        "connected.png",
        "image/png",
        "image" as never,
        8,
        "raw/aa/bb/connected.png",
        { id: ASSET_ID as never, },
      );

      await insertAssetLinks(db, ASSET_ID, "character", "char-9",);

      await db.insertInto("asset_transforms",).values({
        asset_id: ASSET_ID,
        context: TransformContext.Default,
        focal_point_x: 0.5,
        focal_point_y: 0.5,
      },).execute();

      const shareTarget = "00000000-0000-4000-8000-0000000000c1";
      const sharer = "00000000-0000-4000-8000-0000000000c2";
      await db.insertInto("actors",).values({ id: shareTarget, display_name: "Share Target", },).execute();
      await db.insertInto("actors",).values({ id: sharer, display_name: "Sharer", },).execute();
      await db.insertInto("asset_shares",).values({
        id: "00000000-0000-4000-8000-0000000000c3",
        asset_id: ASSET_ID,
        shared_with_id: shareTarget,
        shared_by_id: sharer,
      },).execute();

      await db.insertInto("personas",).values({
        id: crypto.randomUUID(),
        user_id: owner.id,
        name: "Avatar Persona",
        avatar_asset_id: ASSET_ID,
      },).execute();

      expect(await deleteAsset({ database: db, assetId: ASSET_ID, uploadDir, },),).toBe(true,);

      const links = await db.selectFrom("asset_links",).selectAll().where("asset_id", "=", ASSET_ID,).execute();
      expect(links,).toEqual([],);
      const transforms = await db.selectFrom("asset_transforms",).selectAll().where("asset_id", "=", ASSET_ID,)
        .execute();

      expect(transforms,).toEqual([],);
      const shares = await db.selectFrom("asset_shares",).selectAll().where("asset_id", "=", ASSET_ID,).execute();
      expect(shares,).toEqual([],);
      const persona = await db.selectFrom("personas",).selectAll().executeTakeFirstOrThrow();
      expect(persona.avatar_asset_id,).toBeNull();
      const record = await db.selectFrom("assets",).selectAll().where("id", "=", ASSET_ID,).executeTakeFirst();
      expect(record,).toBeUndefined();
    } finally {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
    }
  });

  test("keeps the file when the metadata transaction fails", async () => {
    // The unlink used to run BEFORE the FK-cleanup transaction, so a failed
    // commit left a live row pointing at bytes that were already gone —
    // unrecoverable data loss with no trace.
    const { db, sqlite, } = await createTestDb();
    const uploadDir = mkdtempSync(join(tmpdir(), "ll-asset-del-",),);
    try {
      await seedWithFile(db, uploadDir,);

      // A BEFORE DELETE trigger makes the assets delete abort, simulating a
      // commit failure partway through the FK cleanup.
      sqlite.exec(
        "CREATE TRIGGER block_asset_delete BEFORE DELETE ON assets " +
          "WHEN OLD.id = '" + ASSET_ID + "' BEGIN SELECT RAISE(ABORT, 'simulated commit failure'); END;",
      );

      await expect(
        deleteAsset({ database: db, assetId: ASSET_ID, uploadDir, },),
      ).rejects.toThrow();

      expect(existsSync(join(uploadDir, STORAGE_PATH,),),).toBe(true,);
      const record = await db.selectFrom("assets",).selectAll().where("id", "=", ASSET_ID,).executeTakeFirst();
      expect(record,).toBeDefined();
    } finally {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
    }
  });

  test("removes matching asset backup records and keeps unrelated ones", async () => {
    const { db, sqlite, } = await createTestDb();
    const uploadDir = mkdtempSync(join(tmpdir(), "ll-asset-del-",),);
    try {
      await seedWithFile(db, uploadDir,);
      const owner = await db.selectFrom("users",).select("id",).where("username", "=", OWNER,)
        .executeTakeFirstOrThrow();

      const otherAssetId = "00000000-0000-4000-8000-0000000000d1";
      const matchingId = "backup-match";
      const unrelatedId = "backup-other";

      await db.insertInto("backup_records",).values({
        id: matchingId,
        resource_type: "asset",
        owner_id: owner.id,
        content_hash: "hash-match",
        server_hash: null,
        payload: JSON.stringify({ assetId: ASSET_ID, storagePath: STORAGE_PATH, },),
      },).execute();

      await db.insertInto("backup_records",).values({
        id: unrelatedId,
        resource_type: "asset",
        owner_id: owner.id,
        content_hash: "hash-other",
        server_hash: null,
        payload: JSON.stringify({ assetId: otherAssetId, storagePath: "raw/other.png", },),
      },).execute();

      await db.insertInto("backup_records",).values({
        id: "backup-other-owner",
        resource_type: "asset",
        owner_id: "other-owner",
        content_hash: "hash-owner",
        server_hash: null,
        payload: JSON.stringify({ assetId: ASSET_ID, storagePath: STORAGE_PATH, },),
      },).execute();

      expect(await deleteAsset({ database: db, assetId: ASSET_ID, uploadDir, },),).toBe(true,);

      const matching = await db.selectFrom("backup_records",).select("id",).where("id", "=", matchingId,)
        .executeTakeFirst();

      expect(matching,).toBeUndefined();

      const unrelated = await db.selectFrom("backup_records",).select("id",).where("id", "=", unrelatedId,)
        .executeTakeFirst();

      expect(unrelated?.id,).toBe(unrelatedId,);

      const otherOwner = await db.selectFrom("backup_records",).select("id",).where("id", "=", "backup-other-owner",)
        .executeTakeFirst();

      expect(otherOwner?.id,).toBe("backup-other-owner",);
    } finally {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
    }
  });

  test("removes a backup whose payload only parses to the asset id", async () => {
    const { db, sqlite, } = await createTestDb();
    const uploadDir = mkdtempSync(join(tmpdir(), "ll-asset-del-",),);
    try {
      await seedWithFile(db, uploadDir,);
      const owner = await db.selectFrom("users",).select("id",).where("username", "=", OWNER,)
        .executeTakeFirstOrThrow();

      // Pretty-printed JSON: a text LIKE on `"assetId":"<id>"` misses the space.
      await db.insertInto("backup_records",).values({
        id: "backup-pretty",
        resource_type: "asset",
        owner_id: owner.id,
        content_hash: "hash-pretty",
        server_hash: null,
        payload: JSON.stringify({ assetId: ASSET_ID, }, null, 2,),
      },).execute();

      expect(await deleteAsset({ database: db, assetId: ASSET_ID, uploadDir, },),).toBe(true,);
      const row = await db.selectFrom("backup_records",).select("id",).where("id", "=", "backup-pretty",)
        .executeTakeFirst();

      expect(row,).toBeUndefined();
    } finally {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
    }
  });

  test("a backup cleanup failure does not fail the delete", async () => {
    const { db, sqlite, } = await createTestDb();
    const uploadDir = mkdtempSync(join(tmpdir(), "ll-asset-del-",),);
    try {
      await seedWithFile(db, uploadDir,);
      const owner = await db.selectFrom("users",).select("id",).where("username", "=", OWNER,)
        .executeTakeFirstOrThrow();

      await db.insertInto("backup_records",).values({
        id: "backup-blocked",
        resource_type: "asset",
        owner_id: owner.id,
        content_hash: "hash-blocked",
        server_hash: null,
        payload: JSON.stringify({ assetId: ASSET_ID, },),
      },).execute();

      sqlite.exec(
        "CREATE TRIGGER block_backup_delete BEFORE DELETE ON backup_records " +
          "BEGIN SELECT RAISE(ABORT, 'simulated backup failure'); END;",
      );

      expect(await deleteAsset({ database: db, assetId: ASSET_ID, uploadDir, },),).toBe(true,);
      expect(existsSync(join(uploadDir, STORAGE_PATH,),),).toBe(false,);
      const record = await db.selectFrom("assets",).select("id",).where("id", "=", ASSET_ID,)
        .executeTakeFirst();

      expect(record,).toBeUndefined();
    } finally {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
    }
  });
});
