// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset lifecycle sweeps: archive flag, orphan prune, bounded quota eviction.
 *
 * Resource contract (parallel-safe): one `:memory:` SQLite per test
 * (createTestDb, destroyed in afterEach) and one unique `mkdtemp` upload dir
 * per test (removed in afterEach). No fixed paths, ports, process globals, or
 * ordering dependence.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { existsSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import path from "node:path";
import { AssetLinkEntity, AssetType, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import { insertAssetLinks, insertAssets, insertUsers, } from "../../../../../src/test-utils/insert-helpers";
import { evictAssetsOverQuota, pruneOrphanAssets, setAssetArchived, } from "./lifecycle";

const OWNER_ID = "lifecycle-owner";
const DAY_MS = 24 * 60 * 60 * 1000;

/** SQLite `datetime('now')` text form, `daysAgo` in the past. */
function oldTimestamp(daysAgo: number,): string {
  return new Date(Date.now() - daysAgo * DAY_MS,).toISOString().slice(0, 19,).replace("T", " ",);
}

async function seedAsset(
  db: Kysely<DB>,
  opts: {
    id: string;
    sizeBytes: number;
    createdAt?: string;
    archivedAt?: string | null;
    liveLinks?: number;
  },
): Promise<void> {
  await insertAssets(
    db,
    OWNER_ID,
    `${opts.id}.png`,
    "image/png",
    AssetType.Image,
    opts.sizeBytes,
    `${opts.id}.png`,
    { id: opts.id, created_at: opts.createdAt, archived_at: opts.archivedAt ?? null, },
  );

  for (let i = 0; i < (opts.liveLinks ?? 0); i++) {
    await insertAssetLinks(db, opts.id, AssetLinkEntity.Actor, `actor-${crypto.randomUUID()}`,);
  }
}

async function assetExists(db: Kysely<DB>, id: string,): Promise<boolean> {
  const row = await db.selectFrom("assets",).select("id",).where("id", "=", id,).executeTakeFirst();
  return row !== undefined;
}

describe("asset lifecycle", () => {
  let db: Kysely<DB>;
  let sqlite: { close(): void };
  let uploadDir = "";

  beforeEach(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    sqlite = ctx.sqlite;
    uploadDir = mkdtempSync(path.join(tmpdir(), "loop-lore-assets-",),);
    await insertUsers(db, "owner", "Owner", { id: OWNER_ID, },);
  },);

  afterEach(async () => {
    await db.destroy();
    sqlite.close();
    if (uploadDir !== "") { rmSync(uploadDir, { recursive: true, force: true, },); }
  },);

  it("archive flag is owner-scoped and reversible", async () => {
    const id = crypto.randomUUID();
    await seedAsset(db, { id, sizeBytes: 10, },);

    expect(await setAssetArchived(db, { assetId: id, ownerId: "someone-else", archived: true, },),).toBe(false,);
    expect(await setAssetArchived(db, { assetId: id, ownerId: OWNER_ID, archived: true, },),).toBe(true,);
    let row = await db.selectFrom("assets",).select("archived_at",).where("id", "=", id,).executeTakeFirst();
    expect(row?.archived_at,).not.toBeNull();

    expect(await setAssetArchived(db, { assetId: id, ownerId: OWNER_ID, archived: false, },),).toBe(true,);
    row = await db.selectFrom("assets",).select("archived_at",).where("id", "=", id,).executeTakeFirst();
    expect(row?.archived_at,).toBeNull();
  });

  it("prunes old unreferenced assets, keeps referenced and fresh ones; dry run deletes nothing", async () => {
    const orphan = crypto.randomUUID();
    const referenced = crypto.randomUUID();
    const fresh = crypto.randomUUID();
    const orphanFile = path.join(uploadDir, `${orphan}.png`,);

    await seedAsset(db, { id: orphan, sizeBytes: 100, createdAt: oldTimestamp(30,), },);
    writeFileSync(orphanFile, "x",);
    await seedAsset(db, { id: referenced, sizeBytes: 100, createdAt: oldTimestamp(30,), liveLinks: 1, },);
    await seedAsset(db, { id: fresh, sizeBytes: 100, },);

    const dry = await pruneOrphanAssets({ database: db, uploadDir, dryRun: true, },);
    expect(dry.ids,).toEqual([orphan,],);
    expect(dry.deleted,).toBe(0,);
    expect(existsSync(orphanFile,),).toBe(true,);

    const real = await pruneOrphanAssets({ database: db, uploadDir, },);
    expect(real.deleted,).toBe(1,);
    expect(real.freedBytes,).toBe(100,);
    expect(existsSync(orphanFile,),).toBe(false,);
    expect(await assetExists(db, orphan,),).toBe(false,);
    expect(await assetExists(db, referenced,),).toBe(true,);
    expect(await assetExists(db, fresh,),).toBe(true,);
  });

  it("eviction is bounded by maxEvictions and never evicts a live-referenced asset", async () => {
    const live = crypto.randomUUID();
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    const c = crypto.randomUUID();

    await seedAsset(db, { id: live, sizeBytes: 100, createdAt: oldTimestamp(40,), liveLinks: 1, },);
    await seedAsset(db, { id: a, sizeBytes: 100, createdAt: oldTimestamp(30,), },);
    await seedAsset(db, { id: b, sizeBytes: 100, createdAt: oldTimestamp(20,), },);
    await seedAsset(db, { id: c, sizeBytes: 100, createdAt: oldTimestamp(10,), },);

    // 400 bytes stored, cap 150: two assets would have to go, the bound allows two.
    const dry = await evictAssetsOverQuota(
      { database: db, uploadDir, maxBytes: 150, maxEvictions: 2, dryRun: true, },
    );

    expect(dry.ids,).toEqual([a, b,],);
    expect(dry.deleted,).toBe(0,);

    const real = await evictAssetsOverQuota({ database: db, uploadDir, maxBytes: 150, maxEvictions: 1, },);
    expect(real.deleted,).toBe(1,);
    expect(real.freedBytes,).toBe(100,);
    expect(await assetExists(db, live,),).toBe(true,);
    expect(await assetExists(db, a,),).toBe(false,);
    expect(await assetExists(db, b,),).toBe(true,);
    expect(await assetExists(db, c,),).toBe(true,);
  });
});
