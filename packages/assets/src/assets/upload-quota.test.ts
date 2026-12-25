// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Upload-time storage quota at the asset trust boundary.
 *
 * `handleUpload` is the single seam every HTTP upload funnels through (the
 * /api/v1/assets route and voice notes), so these tests pin what an operator
 * sees there when `instance_storage_budgets` is configured:
 *
 *   under limit   -> 201, one row and its file
 *   over limit    -> 429 `federation.quota_exceeded`, NO row and NO file
 *   root missing  -> 507, same atomicity
 *   eviction      -> bounded oldest-first, only unreferenced/archived assets
 *   concurrent    -> every success owns exactly one file, never an orphan
 *
 * The refusal must happen BEFORE `storeFile`, otherwise a rejected upload
 * leaves bytes no row references (the orphan-prune job would later sweep
 * them, but the upload itself must not create the mess).
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { createConfigSchema, } from "../../../../src/config/schema-class";
import { AssetLinkEntity, AssetType, StorageBudgetScope, StorageEvictionPolicy, } from "../../../../src/db/enums";
import type { DB, } from "../../../../src/db/schema";
import { readStorageUsage, } from "../../../../src/federation/storage-usage";
import { createTestDb, destroyTestDb, type TestDb, } from "../../../../src/test-utils/create-test-db";
import {
  insertAssetLinks,
  insertAssets,
  insertInstanceStorageBudgets,
  insertUsers,
} from "../../../../src/test-utils/insert-helpers";
import { makeMinimalPng, } from "./test-helpers";
import { handleUpload, } from "./upload";

const OWNER = "owner-upload-quota";

let fixture: TestDb;
let db: Kysely<DB>;
let uploadDir: string;

beforeEach(async () => {
  fixture = await createTestDb();
  db = fixture.db;
  uploadDir = mkdtempSync(join(tmpdir(), "loop-lore-upload-quota-",),);
  await insertUsers(db, OWNER, "Owner", { id: OWNER, },);
},);

afterEach(async () => {
  rmSync(uploadDir, { recursive: true, force: true, },);
  await destroyTestDb(fixture,);
},);

/** A multipart upload of a real (minimal) PNG; distinct sizes mean distinct bytes. */
function pngForm(width = 8, height = 6,): FormData {
  const png = makeMinimalPng(width, height,);
  const bytes = new Uint8Array(png.length,);
  bytes.set(png,);
  const form = new FormData();
  form.append("file", new File([bytes.buffer,], "scene.png", { type: "image/png", },),);
  return form;
}

async function upload(form = pngForm(), dir = uploadDir, userId = OWNER,) {
  return handleUpload({
    request: new Request("http://localhost/api/assets", { method: "POST", body: form, },),
    userId,
    database: db,
    uploadDir: dir,
    maxFileSize: createConfigSchema().defaults.assets.maxFileSize,
  },);
}

/** Every regular file under `dir`, recursively (empty when it does not exist). */
function listFiles(dir: string,): string[] {
  if (!existsSync(dir,)) { return []; }
  return readdirSync(dir, { withFileTypes: true, },).flatMap((entry,) => {
    const path = join(dir, entry.name,);
    return entry.isDirectory() ? listFiles(path,) : [path,];
  },);
}

/** Seed an asset AND its file so eviction and the reference set agree. */
async function seedAsset(opts: {
  id: string;
  bytes: number;
  createdAt: string;
  link?: AssetLinkEntity;
},): Promise<string> {
  mkdirSync(join(uploadDir, opts.id,), { recursive: true, },);
  const storagePath = join(opts.id, "asset.bin",);
  writeFileSync(join(uploadDir, storagePath,), Buffer.alloc(16, 1,),);
  await insertAssets(db, OWNER, `${opts.id}.bin`, "image/png", AssetType.Image, opts.bytes, storagePath, {
    id: opts.id,
    created_at: opts.createdAt,
  },);

  if (opts.link) { await insertAssetLinks(db, opts.id, opts.link, "entity-1",); }
  return join(uploadDir, storagePath,);
}

describe("upload-time storage quota", () => {
  test("accepts an upload under the hard limit and stores one row with its file", async () => {
    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Image,
      hard_limit_bytes: 10_000_000,
    },);

    const res = await upload();
    expect(res.status,).toBe(201,);

    const row = await db.selectFrom("assets",).select("storage_path",).executeTakeFirstOrThrow();
    expect(existsSync(join(uploadDir, row.storage_path,),),).toBe(true,);
  });

  test("refuses an over-limit upload with 429 and leaves no row or file", async () => {
    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Image,
      hard_limit_bytes: 1,
    },);

    const res = await upload();
    expect(res.status,).toBe(429,);
    const body = await res.json() as { code?: string };
    expect(body.code,).toBe("federation.quota_exceeded",);

    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(0,);
    expect(readdirSync(uploadDir,),).toEqual([],);
  });

  test("maps an unreachable asset root to 507 and still stores nothing", async () => {
    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Image,
      hard_limit_bytes: 10_000_000,
    },);

    const missingDir = join(tmpdir(), "loop-lore-upload-quota-absent-7c1e",);

    const res = await upload(pngForm(), missingDir,);
    expect(res.status,).toBe(507,);
    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(0,);
  });

  test("per-scope: an audio budget ignores an image upload, the image budget refuses it", async () => {
    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Audio,
      hard_limit_bytes: 1,
    },);

    expect((await upload()).status,).toBe(201,);

    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Image,
      hard_limit_bytes: 1,
    },);

    expect((await upload(pngForm(9, 7,),)).status,).toBe(429,);

    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(1,);
  });

  test("the total budget governs every asset class", async () => {
    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Total,
      hard_limit_bytes: 1,
    },);

    expect((await upload()).status,).toBe(429,);
  });

  test("oldest-first eviction frees unreferenced bytes before accepting and never a live asset", async () => {
    const oldFile = await seedAsset({ id: "old-unref", bytes: 800, createdAt: "2026-01-01T00:00:00.000Z", },);
    const liveFile = await seedAsset({
      id: "live",
      bytes: 800,
      createdAt: "2026-02-01T00:00:00.000Z",
      link: AssetLinkEntity.Message,
    },);

    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Image,
      hard_limit_bytes: 1_000,
      eviction_policy: StorageEvictionPolicy.OldestFirst,
    },);

    // 1600 stored + the new PNG > 1000: the 800-byte unreferenced asset frees
    // enough room, the live-linked one is an absolute veto.
    expect((await upload()).status,).toBe(201,);
    expect(existsSync(oldFile,),).toBe(false,);
    expect(existsSync(liveFile,),).toBe(true,);

    const ids = (await db.selectFrom("assets",).select("id",).execute()).map((row,) => row.id);
    expect(ids,).toContain("live",);
    expect(ids,).not.toContain("old-unref",);
    expect(ids,).toHaveLength(2,);
  });

  test("refuses when eviction cannot free enough and keeps the live asset", async () => {
    const liveFile = await seedAsset({
      id: "live",
      bytes: 980,
      createdAt: "2026-01-01T00:00:00.000Z",
      link: AssetLinkEntity.Character,
    },);

    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Image,
      hard_limit_bytes: 1_000,
      eviction_policy: StorageEvictionPolicy.OldestFirst,
    },);

    expect((await upload()).status,).toBe(429,);
    expect(existsSync(liveFile,),).toBe(true,);
    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(1,);
  });

  test("an upload refusal archives and prunes nothing", async () => {
    const oldFile = await seedAsset({ id: "old-unref", bytes: 10, createdAt: "2026-01-01T00:00:00.000Z", },);
    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Image,
      hard_limit_bytes: 1,
      eviction_policy: StorageEvictionPolicy.None,
    },);

    expect((await upload()).status,).toBe(429,);
    const row = await db.selectFrom("assets",).select("archived_at",).where("id", "=", "old-unref",)
      .executeTakeFirstOrThrow();

    expect(row.archived_at,).toBeNull();
    expect(existsSync(oldFile,),).toBe(true,);
  });

  test("concurrent under-limit uploads each own exactly one row and one file", async () => {
    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Image,
      hard_limit_bytes: 10_000_000,
    },);

    const results = await Promise.all([
      upload(pngForm(4, 3,),),
      upload(pngForm(40, 30,),),
      upload(pngForm(400, 300,),),
    ],);

    expect(results.map((res,) => res.status),).toEqual([201, 201, 201,],);

    const rows = await db.selectFrom("assets",).select(["id", "size_bytes", "storage_path",],).execute();
    expect(rows,).toHaveLength(3,);
    for (const row of rows) { expect(existsSync(join(uploadDir, row.storage_path,),),).toBe(true,); }

    const usage = await readStorageUsage({ database: db, scope: StorageBudgetScope.Image, },);
    expect(usage.totalBytes,).toBe(rows.reduce((sum, row,) => sum + row.size_bytes, 0,),);
  });

  test("concurrent uploads cannot overshoot the hard limit", async () => {
    // Every minimal PNG is the same size; eight concurrent uploads with
    // distinct dimensions (distinct bytes, so no dedupe) and room for three.
    // Each upload alone fits, so a check-then-act gate lets all eight through.
    const size = makeMinimalPng(40, 30,).length;
    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Image,
      hard_limit_bytes: size * 3,
    },);

    const results = await Promise.all(
      Array.from({ length: 8, }, (_, index,) => upload(pngForm(40 + index, 30 + index,),),),
    );

    const statuses = results.map((res,) => res.status);
    expect(statuses.filter((status,) => status === 201),).toHaveLength(3,);
    expect(statuses.filter((status,) => status === 429),).toHaveLength(5,);

    const usage = await readStorageUsage({ database: db, scope: StorageBudgetScope.Image, },);
    expect(usage.totalBytes,).toBeLessThanOrEqual(size * 3,);

    const rows = await db.selectFrom("assets",).select("storage_path",).execute();
    expect(rows,).toHaveLength(3,);
    // No refused upload left bytes behind: the raw files are exactly the rows.
    const rawFiles = listFiles(join(uploadDir, "raw",),).sort();
    const rowFiles = rows.map((row,) => join(uploadDir, row.storage_path,)).sort();
    expect(rawFiles,).toEqual(rowFiles,);
  });

  test("a failed asset insert rolls back and drops the stored bytes", async () => {
    // No users row for this owner: the assets.owner_id foreign key rejects the
    // INSERT after the file is on disk, so the failure path must remove it.
    await expect(upload(pngForm(), uploadDir, "missing-owner",),).rejects.toThrow();
    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(0,);
    expect(listFiles(join(uploadDir, "raw",),),).toEqual([],);
  });
});
