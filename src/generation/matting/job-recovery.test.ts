// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the matting journal write-through and boot restore.
 *
 * Resource contract: every test owns a per-test in-memory DB via
 * `createTestDb()` in `beforeEach` + `destroyTestDb(fixture)` in
 * `afterEach`; the module-level job journal is wired to that DB in
 * `beforeEach` and unwired in `afterEach`; unique job/asset ids; the
 * process-global matting store is exercised through unique ids only.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { AssetAlphaStatus, AssetType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createJobJournal, getJobJournal, INTERRUPTED_BY_RESTART, setJobJournal, } from "../../services/job-journal";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertAssets, insertUsers, } from "../../test-utils/insert-helpers";
import { isMattingJobRecord, restoreMattingJob, } from "./job-recovery";
import { cancelJob, getJob, releaseJob, settleJob, storeJob, } from "./job-store";
import type { MattingJob, MattingJobId, } from "./types";

function job(id: string, overrides: Partial<MattingJob> = {},): MattingJob {
  return {
    id: id as MattingJobId,
    assetId: "asset-1",
    ownerId: "user-1",
    providerName: "rembg-local",
    status: "running",
    previousStatus: AssetAlphaStatus.Raw,
    startedAt: new Date().toISOString(),
    ...overrides,
  };
}

async function row(db: Kysely<DB>, id: string,): Promise<Record<string, unknown> | undefined> {
  const rows = await db.selectFrom("background_jobs",).selectAll().where("id", "=", id,).execute();
  return rows[0];
}

describe("matting journal", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    setJobJournal(createJobJournal(fixture.db,),);
  },);

  afterEach(async () => {
    setJobJournal(undefined,);
    await destroyTestDb(fixture,);
  },);

  test("storeJob journals kind=matting with the whole record", async () => {
    storeJob(job("mj-1",),);
    await getJobJournal()!.flush();
    const r = await row(fixture.db, "mj-1",);
    expect(r?.kind,).toBe("matting",);
    expect(JSON.parse(String(r?.payload,),),).toMatchObject({ assetId: "asset-1", status: "running", },);
  });

  test("settleJob releases the row", async () => {
    const j = job("mj-2",);
    storeJob(j,);
    j.status = "completed";
    settleJob(j,);
    await getJobJournal()!.flush();
    expect(await row(fixture.db, "mj-2",),).toBeUndefined();
  });

  test("releaseJob drops the row directly", async () => {
    storeJob(job("mj-4",),);
    releaseJob("mj-4" as MattingJobId,);
    await getJobJournal()!.flush();
    expect(await row(fixture.db, "mj-4",),).toBeUndefined();
  });

  test("cancelJob releases the row", async () => {
    storeJob(job("mj-3", { status: "pending", },),);
    expect(cancelJob("mj-3" as MattingJobId,),).toBe(true,);
    await getJobJournal()!.flush();
    expect(await row(fixture.db, "mj-3",),).toBeUndefined();
  });
});

describe("restoreMattingJob", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
    setJobJournal(createJobJournal(fixture.db,),);
  },);

  afterEach(async () => {
    setJobJournal(undefined,);
    await destroyTestDb(fixture,);
  },);

  test("an in-flight record returns failed, readable, and its row is deleted", async () => {
    await restoreMattingJob(job("mr-1",), { database: db, },);
    await getJobJournal()!.flush();

    const stored = getJob("mr-1" as MattingJobId,);
    expect(stored?.status,).toBe("failed",);
    expect(stored?.error,).toBe(INTERRUPTED_BY_RESTART,);
    expect(stored?.completedAt,).toBeDefined();
    expect(await row(db, "mr-1",),).toBeUndefined();
  });

  test("an asset left matting_pending heals to matting_failed (raw before)", async () => {
    const userId = await insertUsers(db, "owner", "Owner",);
    const assetId = await insertAssets(db, userId, "a.png", "image/png", AssetType.Image, 10, "p/a.png", {
      alpha_status: AssetAlphaStatus.MattingPending,
    },);

    await restoreMattingJob(job("mr-2", { assetId, previousStatus: AssetAlphaStatus.Raw, },), { database: db, },);
    const asset = await db.selectFrom("assets",).selectAll().where("id", "=", assetId,).executeTakeFirstOrThrow();
    expect(asset.alpha_status,).toBe(AssetAlphaStatus.MattingFailed,);
  });

  test("a previously matted asset heals to raw", async () => {
    const userId = await insertUsers(db, "owner2", "Owner",);
    const assetId = await insertAssets(db, userId, "b.png", "image/png", AssetType.Image, 10, "p/b.png", {
      alpha_status: AssetAlphaStatus.MattingPending,
    },);

    await restoreMattingJob(job("mr-3", { assetId, previousStatus: AssetAlphaStatus.Matted, },), { database: db, },);
    const asset = await db.selectFrom("assets",).selectAll().where("id", "=", assetId,).executeTakeFirstOrThrow();
    expect(asset.alpha_status,).toBe(AssetAlphaStatus.Raw,);
  });

  test("an asset in any other state is not touched", async () => {
    const userId = await insertUsers(db, "owner3", "Owner",);
    const assetId = await insertAssets(db, userId, "c.png", "image/png", AssetType.Image, 10, "p/c.png", {
      alpha_status: AssetAlphaStatus.Matted,
    },);

    await restoreMattingJob(job("mr-4", { assetId, previousStatus: AssetAlphaStatus.Raw, },), { database: db, },);
    const asset = await db.selectFrom("assets",).selectAll().where("id", "=", assetId,).executeTakeFirstOrThrow();
    expect(asset.alpha_status,).toBe(AssetAlphaStatus.Matted,);
  });

  test("the guard rejects malformed payloads", () => {
    expect(isMattingJobRecord(null,),).toBe(false,);
    expect(isMattingJobRecord({},),).toBe(false,);
    expect(isMattingJobRecord(job("x", { status: "alien" as MattingJob["status"], },),),).toBe(false,);
    expect(isMattingJobRecord(job("x", { startedAt: 5 as unknown as string, },),),).toBe(false,);
    expect(isMattingJobRecord(job("x",),),).toBe(true,);
  });
});
