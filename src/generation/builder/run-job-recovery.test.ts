// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the builder-run journal write-through and boot restore.
 *
 * Resource contract: every test owns a per-test in-memory DB via
 * `createTestDb()` in `beforeEach` + `destroyTestDb(fixture)` in
 * `afterEach`; the module-level job journal is wired to that DB in
 * `beforeEach` and unwired in `afterEach`; `clearRunJobs()` resets the
 * process-global store per test; unique ids — no ordering dependence.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createJobJournal, getJobJournal, INTERRUPTED_BY_RESTART, setJobJournal, } from "../../services/job-journal";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { isChainRunJobRecord, restoreChainRunJob, } from "./run-job-recovery";
import {
  type ChainRunJob,
  clearRunJobs,
  createRunJob,
  getRunJob,
  insertRunJob,
  releaseRunJob,
  settleRunJob,
} from "./run-job-store";

async function row(db: Kysely<DB>, id: string,): Promise<Record<string, unknown> | undefined> {
  const rows = await db.selectFrom("background_jobs",).selectAll().where("id", "=", id,).execute();
  return rows[0];
}

describe("builder_run journal", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    clearRunJobs();
    setJobJournal(createJobJournal(fixture.db,),);
  },);

  afterEach(async () => {
    setJobJournal(undefined,);
    await destroyTestDb(fixture,);
  },);

  test("createRunJob journals kind=builder_run without results", async () => {
    const job = createRunJob({ ownerId: "user-1", chainId: "chain-1", totalSteps: 3, },);
    await getJobJournal()!.flush();
    const r = await row(fixture.db, job.id,);
    expect(r?.kind,).toBe("builder_run",);
    const payload = JSON.parse(String(r?.payload,),) as Record<string, unknown>;
    expect(payload,).toEqual({
      id: job.id,
      ownerId: "user-1",
      chainId: "chain-1",
      status: "pending",
      totalSteps: 3,
      completedSteps: 0,
    },);

    expect("results" in payload,).toBe(false,);
  });

  test("releaseRunJob drops the row directly", async () => {
    const job = createRunJob({ ownerId: "user-9", chainId: "chain-9", totalSteps: 1, },);
    releaseRunJob(job.id,);
    await getJobJournal()!.flush();
    expect(await row(fixture.db, job.id,),).toBeUndefined();
  });

  test("settleRunJob releases the row after a completed run", async () => {
    const job = createRunJob({ ownerId: "user-1", chainId: "chain-1", totalSteps: 1, },);
    job.status = "completed";
    settleRunJob(job,);
    await getJobJournal()!.flush();
    expect(await row(fixture.db, job.id,),).toBeUndefined();
  });

  test("settleRunJob releases the row after a failed run and stamps completedAt", async () => {
    const job = createRunJob({ ownerId: "user-1", chainId: "chain-1", totalSteps: 1, },);
    job.status = "failed";
    job.error = "boom";
    expect(job.completedAt,).toBeNull();
    settleRunJob(job,);
    expect(job.completedAt,).not.toBeNull();
    await getJobJournal()!.flush();
    expect(await row(fixture.db, job.id,),).toBeUndefined();
  });
});

describe("restoreChainRunJob", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    clearRunJobs();
    setJobJournal(createJobJournal(fixture.db,),);
  },);

  afterEach(async () => {
    setJobJournal(undefined,);
    await destroyTestDb(fixture,);
  },);

  test("an in-flight record comes back failed under its durable id, row deleted", async () => {
    const record = {
      id: "br-1",
      ownerId: "user-1",
      chainId: "chain-1",
      status: "running" as const,
      totalSteps: 4,
      completedSteps: 1,
    };

    restoreChainRunJob(record,);
    await getJobJournal()!.flush();

    const job = getRunJob("br-1",);
    expect(job?.status,).toBe("failed",);
    expect(job?.error,).toBe(INTERRUPTED_BY_RESTART,);
    expect(job?.results,).toEqual([],);
    expect(job?.completedSteps,).toBe(1,);
    expect(job?.completedAt,).not.toBeNull();
    expect(await row(fixture.db, "br-1",),).toBeUndefined();
  });

  test("the guard rejects malformed payloads", () => {
    expect(isChainRunJobRecord(null,),).toBe(false,);
    expect(isChainRunJobRecord({},),).toBe(false,);
    expect(isChainRunJobRecord({ id: 1, },),).toBe(false,);
    const ok: unknown = {
      id: "x",
      ownerId: "u",
      chainId: "c",
      status: "running",
      totalSteps: 1,
      completedSteps: 0,
    };

    expect(isChainRunJobRecord(ok,),).toBe(true,);
  });

  test("insertRunJob accepts a restore-shaped job", () => {
    const job: ChainRunJob = {
      id: "br-2",
      ownerId: "user-1",
      chainId: "chain-1",
      status: "failed",
      totalSteps: 2,
      completedSteps: 0,
      results: [],
      error: null,
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    };

    insertRunJob(job,);
    expect(getRunJob("br-2",),).toBe(job,);
  });
});
