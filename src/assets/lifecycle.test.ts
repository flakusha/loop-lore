// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import path from "node:path";
import { AssetLinkEntity, AssetType, StorageBudgetScope, StorageEvictionPolicy, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertAssetLinks,
  insertAssets,
  insertInstanceStorageBudgets,
  insertUsers,
} from "../test-utils/insert-helpers";
import { runAssetLifecycle, } from "./lifecycle";

const OWNER = "owner-lifecycle";
const DAY_MS = 86_400_000;

let db: Kysely<DB>;
let sqlite: { close(): void };
let uploadDir: string;

beforeEach(async () => {
  const ctx = await createTestDb();
  db = ctx.db;
  sqlite = ctx.sqlite;
  uploadDir = mkdtempSync(path.join(tmpdir(), "loop-lore-lifecycle-",),);
  await insertUsers(db, OWNER, "Owner", { id: OWNER, },);
},);

afterEach(async () => {
  rmSync(uploadDir, { recursive: true, force: true, },);
  await db.destroy();
  sqlite.close();
},);

async function seedAsset(opts: {
  id: string;
  bytes: number;
  createdAt: string;
  archivedAt?: string | null;
},): Promise<string> {
  const storagePath = `raw/${opts.id.slice(0, 2,)}/${opts.id}.bin`;
  const absolute = path.join(uploadDir, storagePath,);
  mkdirSync(path.dirname(absolute,), { recursive: true, },);
  writeFileSync(absolute, Buffer.alloc(8, 1,),);
  await insertAssets(db, OWNER, `${opts.id}.bin`, "image/png", AssetType.Image, opts.bytes, storagePath, {
    id: opts.id,
    created_at: opts.createdAt,
  },);

  if (opts.archivedAt !== undefined) {
    await db.updateTable("assets",).set({ archived_at: opts.archivedAt, },).where("id", "=", opts.id,).execute();
  }

  return absolute;
}

describe("runAssetLifecycle", () => {
  test("dry-run mutates nothing; real pass archives unreferenced and prunes only old orphans", async () => {
    const now = Date.UTC(2026, 5, 10, 12, 0, 0,);
    const old = "2026-01-01T00:00:00.000Z";
    const refFile = await seedAsset({ id: "ref-asset", bytes: 10, createdAt: old, },);
    await insertAssetLinks(db, "ref-asset", AssetLinkEntity.Character, "char-1",);
    await seedAsset({ id: "unref-old", bytes: 10, createdAt: old, },);
    await seedAsset({ id: "recent-asset", bytes: 10, createdAt: "2026-06-10T11:00:00.000Z", },);

    const orphanDir = path.join(uploadDir, "raw", "orphan",);
    mkdirSync(orphanDir, { recursive: true, },);
    const oldOrphan = path.join(orphanDir, "old.bin",);
    const freshOrphan = path.join(orphanDir, "fresh.bin",);
    writeFileSync(oldOrphan, "x",);
    writeFileSync(freshOrphan, "x",);
    const oldTs = new Date(now - 2 * 3600_000,);
    utimesSync(oldOrphan, oldTs, oldTs,);
    utimesSync(freshOrphan, new Date(now,), new Date(now,),);

    const opts = {
      database: db,
      uploadDir,
      now,
      archiveAfterMs: DAY_MS,
      deleteArchivedAfterMs: 30 * DAY_MS,
      orphanGraceMs: 3600_000,
    };

    const dry = await runAssetLifecycle({ ...opts, dryRun: true, },);
    expect(dry.archived,).toEqual(["unref-old",],);
    expect(dry.orphans,).toEqual(["raw/orphan/old.bin",],);
    expect(dry.deleted,).toEqual([],);
    const unrefBefore = await db.selectFrom("assets",).select("archived_at",).where("id", "=", "unref-old",)
      .executeTakeFirst();

    expect(unrefBefore?.archived_at,).toBeNull();
    expect(existsSync(oldOrphan,),).toBe(true,);

    const real = await runAssetLifecycle(opts,);
    expect(real.archived,).toEqual(["unref-old",],);
    expect(real.orphans,).toEqual(["raw/orphan/old.bin",],);
    expect(existsSync(oldOrphan,),).toBe(false,);
    expect(existsSync(freshOrphan,),).toBe(true,);
    expect(existsSync(refFile,),).toBe(true,);

    const rows = await db.selectFrom("assets",).select(["id", "archived_at",],).orderBy("id",).execute();
    expect(rows.find((row,) => row.id === "ref-asset")?.archived_at,).toBeNull();
    expect(rows.find((row,) => row.id === "recent-asset")?.archived_at,).toBeNull();
    expect(rows.find((row,) => row.id === "unref-old")?.archived_at,).not.toBeNull();
  });

  test("hard-deletes expired archived assets but keeps live-linked and recent archived rows", async () => {
    const now = Date.UTC(2026, 5, 10, 12, 0, 0,);
    const oldArchivedFile = await seedAsset({
      id: "archived-old",
      bytes: 10,
      createdAt: "2026-01-01T00:00:00.000Z",
      archivedAt: "2026-01-02T00:00:00.000Z",
    },);

    const liveFile = await seedAsset({
      id: "archived-live",
      bytes: 10,
      createdAt: "2026-01-01T00:00:00.000Z",
      archivedAt: "2026-01-02T00:00:00.000Z",
    },);

    await insertAssetLinks(db, "archived-live", AssetLinkEntity.Character, "char-live",);
    const recentFile = await seedAsset({
      id: "archived-recent",
      bytes: 10,
      createdAt: "2026-05-01T00:00:00.000Z",
      archivedAt: new Date(now - 10 * DAY_MS,).toISOString(),
    },);

    const opts = {
      database: db,
      uploadDir,
      now,
      archiveAfterMs: DAY_MS,
      deleteArchivedAfterMs: 30 * DAY_MS,
      orphanGraceMs: DAY_MS,
    };

    const dry = await runAssetLifecycle({ ...opts, dryRun: true, },);
    expect(dry.deleted,).toEqual(["archived-old",],);
    expect(existsSync(oldArchivedFile,),).toBe(true,);

    const real = await runAssetLifecycle(opts,);
    expect(real.deleted,).toEqual(["archived-old",],);
    expect(existsSync(oldArchivedFile,),).toBe(false,);
    expect(existsSync(liveFile,),).toBe(true,);
    expect(existsSync(recentFile,),).toBe(true,);
    const remaining = await db.selectFrom("assets",).select("id",).orderBy("id",).execute();
    expect(remaining.map((row,) => row.id),).toEqual(["archived-live", "archived-recent",],);
  });

  test("quota eviction is oldest-first and bounded by the pass limit; dry-run mutates nothing", async () => {
    await seedAsset({ id: "unref-a", bytes: 400, createdAt: "2026-06-01T00:00:00.000Z", },);
    await seedAsset({ id: "unref-b", bytes: 400, createdAt: "2026-06-02T00:00:00.000Z", },);
    await seedAsset({ id: "unref-c", bytes: 400, createdAt: "2026-06-03T00:00:00.000Z", },);
    await seedAsset({ id: "protected", bytes: 400, createdAt: "2026-05-01T00:00:00.000Z", },);
    await insertAssetLinks(db, "protected", AssetLinkEntity.Character, "char-protected",);
    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Image,
      hard_limit_bytes: 100,
      eviction_policy: StorageEvictionPolicy.OldestFirst,
    },);

    const opts = {
      database: db,
      uploadDir,
      now: Date.UTC(2026, 5, 10, 12, 0, 0,),
      archiveAfterMs: 365 * DAY_MS,
      deleteArchivedAfterMs: 365 * DAY_MS,
      orphanGraceMs: 365 * DAY_MS,
      limit: 2,
    };

    const dry = await runAssetLifecycle({ ...opts, dryRun: true, },);
    expect(dry.quotaEvicted,).toEqual([],);
    expect(dry.quotaShortfallBytes,).toBe(1500,);
    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(4,);

    const real = await runAssetLifecycle(opts,);
    expect(real.quotaEvicted,).toHaveLength(2,);
    expect(real.quotaShortfallBytes,).toBe(700,);
    const remaining = await db.selectFrom("assets",).select("id",).orderBy("id",).execute();
    expect(remaining.map((row,) => row.id),).toEqual(["protected", "unref-c",],);
  });
});
