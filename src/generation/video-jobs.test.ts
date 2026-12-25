// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the video in-memory job store: store/get, per-owner
 * listing (newest first), and the terminal transitions (done/failed) that
 * only apply while a job is still pending.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { VideoProviderConfig, } from "../config/schema";
import { createJobJournal, getJobJournal, setJobJournal, } from "../services/job-journal";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { cancelVideoJob, } from "./video-jobs";
import {
  __resetVideoJobsForTests,
  completeVideoJob,
  deferVideoJob,
  failVideoJob,
  getVideoJob,
  listDueVideoJobs,
  listVideoJobs,
  markVideoJobRetried,
  pumpDueVideoJobs,
  resumeVideoJob,
  setVideoJobPumpHoldCheck,
  storeVideoJob,
  VIDEO_JOB_STORE_MAX,
  type VideoJob,
  type VideoJobAsset,
} from "./video-jobs";

const ASSET: VideoJobAsset = {
  id: "asset-1",
  url: "/api/v1/assets/asset-1/raw",
  filename: "clip.mp4",
  mimeType: "video/mp4",
  provider: "video-test-provider",
};

/** A pending job owned by `ownerId`. */
function pendingJob(id: string, ownerId: string, createdAt: number,): VideoJob {
  return {
    id,
    ownerId,
    status: "pending",
    request: { prompt: "a cat", },
    providers: [] as VideoProviderConfig[],
    deadline: createdAt + 60_000,
    createdAt,
  };
}

beforeEach(() => {
  __resetVideoJobsForTests();
},);

describe("video job store", () => {
  test("storeVideoJob and getVideoJob round-trip a job", () => {
    storeVideoJob(pendingJob("job-1", "owner-1", 1,),);
    expect(getVideoJob("job-1",)?.ownerId,).toBe("owner-1",);
    expect(getVideoJob("missing",),).toBeUndefined();
  });

  test("listVideoJobs filters by owner and sorts newest first", () => {
    storeVideoJob(pendingJob("job-old", "owner-1", 10,),);
    storeVideoJob(pendingJob("job-new", "owner-1", 20,),);
    storeVideoJob(pendingJob("job-other", "owner-2", 30,),);

    expect(listVideoJobs("owner-1",).map((job,) => job.id),).toEqual(["job-new", "job-old",],);
    expect(listVideoJobs("owner-2",).map((job,) => job.id),).toEqual(["job-other",],);
    expect(listVideoJobs("owner-none",),).toEqual([],);
  });

  test("completeVideoJob marks a pending job done with its asset", () => {
    storeVideoJob(pendingJob("job-1", "owner-1", 1,),);
    expect(completeVideoJob("job-1", ASSET,),).toBe(true,);

    const job = getVideoJob("job-1",);
    expect(job?.status,).toBe("done",);
    expect(job?.asset,).toEqual(ASSET,);
    expect(job?.completedAt,).toBeGreaterThan(0,);
  });

  test("completeVideoJob refuses unknown or already-settled jobs", () => {
    expect(completeVideoJob("missing", ASSET,),).toBe(false,);

    storeVideoJob(pendingJob("job-1", "owner-1", 1,),);
    completeVideoJob("job-1", ASSET,);
    expect(completeVideoJob("job-1", ASSET,),).toBe(false,);
  });

  test("failVideoJob records the error and its status code", () => {
    storeVideoJob(pendingJob("job-1", "owner-1", 1,),);
    expect(failVideoJob("job-1", "engine exploded", 502,),).toBe(true,);

    const job = getVideoJob("job-1",);
    expect(job?.status,).toBe("failed",);
    expect(job?.error,).toBe("engine exploded",);
    expect(job?.errorStatus,).toBe(502,);
  });

  test("failVideoJob refuses unknown or already-settled jobs", () => {
    expect(failVideoJob("missing", "boom", 500,),).toBe(false,);

    storeVideoJob(pendingJob("job-1", "owner-1", 1,),);
    failVideoJob("job-1", "boom", 500,);
    expect(failVideoJob("job-1", "boom", 500,),).toBe(false,);
  });

  test("store stays bounded under a burst: settled jobs evict oldest-first", () => {
    for (let i = 0; i < VIDEO_JOB_STORE_MAX + 50; i += 1) {
      const id = `burst-${i}`;
      storeVideoJob(pendingJob(id, "owner-1", i,),);
      completeVideoJob(id, ASSET,);
    }

    expect(listVideoJobs("owner-1",).length,).toBe(VIDEO_JOB_STORE_MAX,);
    // Oldest settled evicted; newest retained.
    expect(getVideoJob("burst-0",),).toBeUndefined();
    expect(getVideoJob(`burst-${VIDEO_JOB_STORE_MAX + 49}`,),).toBeDefined();
  });

  test("store never evicts a pending job while a settled one remains", () => {
    storeVideoJob(pendingJob("keep-pending", "owner-1", 0,),);
    for (let i = 0; i < VIDEO_JOB_STORE_MAX; i += 1) {
      const id = `settled-${i}`;
      storeVideoJob(pendingJob(id, "owner-1", i + 1,),);
      completeVideoJob(id, ASSET,);
    }

    expect(getVideoJob("keep-pending",),).toBeDefined();
    expect(listVideoJobs("owner-1",).length,).toBe(VIDEO_JOB_STORE_MAX,);
  });

  test("evicting a pending job at the cap marks it discarded and cancels its live closure", () => {
    let cancelled = 0;
    const victim = pendingJob("evict-pending", "owner-1", 0,);
    victim.cancel = () => {
      cancelled += 1;
    };

    storeVideoJob(victim,);

    for (let i = 0; i < VIDEO_JOB_STORE_MAX; i += 1) {
      storeVideoJob(pendingJob(`pending-burst-${i}`, "owner-1", i + 1,),);
    }

    expect(getVideoJob("evict-pending",),).toBeUndefined();
    expect(victim.discarded,).toBe(true,);
    expect(cancelled,).toBe(1,);
  });

  test("deferVideoJob parks a pending job, extends its deadline and stays idempotent", () => {
    const job = pendingJob("job-defer", "owner-1", 1,);
    storeVideoJob(job,);
    const scheduledFor = Date.now() + 60_000;
    const deadlineBefore = job.deadline;
    const before = Date.now();

    expect(deferVideoJob("job-defer", "owner-2", scheduledFor,),).toBe(false,);
    expect(job.deferred,).toBeUndefined();

    expect(deferVideoJob("job-defer", "owner-1", scheduledFor,),).toBe(true,);
    const after = Date.now();
    expect(job.deferred,).toBe(true,);
    expect(job.scheduledFor,).toBe(scheduledFor,);
    expect(job.deadline - deadlineBefore,).toBeLessThanOrEqual(scheduledFor - before,);
    expect(job.deadline - deadlineBefore,).toBeGreaterThanOrEqual(scheduledFor - after,);

    expect(deferVideoJob("job-defer", "owner-1", scheduledFor + 5_000,),).toBe(false,);
    expect(job.scheduledFor,).toBe(scheduledFor,);

    const settled = pendingJob("job-settled", "owner-1", 2,);
    storeVideoJob(settled,);
    completeVideoJob("job-settled", ASSET,);
    expect(deferVideoJob("job-settled", "owner-1", scheduledFor,),).toBe(false,);
  });

  test("listDueVideoJobs returns only deferred pending jobs due at the given time", () => {
    for (const id of ["due", "later", "resumed", "foreign", "settled",]) {
      storeVideoJob(pendingJob(id, id === "foreign" ? "owner-2" : "owner-1", 1,),);
    }

    deferVideoJob("due", "owner-1", 1_000,);
    deferVideoJob("later", "owner-1", 2_000,);
    deferVideoJob("resumed", "owner-1", 500,);
    resumeVideoJob("resumed", "owner-1",);
    deferVideoJob("foreign", "owner-2", 1_500,);
    deferVideoJob("settled", "owner-1", 900,);
    completeVideoJob("settled", ASSET,);

    expect(listDueVideoJobs(1_000,).map((job,) => job.id),).toEqual(["due",],);
    expect(listDueVideoJobs(1_500,).map((job,) => job.id).sort(),).toEqual(["due", "foreign",],);
    expect(listDueVideoJobs(0,),).toEqual([],);
  });

  test("resumeVideoJob clears a deferral only for the owning user", () => {
    const job = pendingJob("job-resume", "owner-1", 1,);
    storeVideoJob(job,);
    deferVideoJob("job-resume", "owner-1", Date.now() + 60_000,);

    expect(resumeVideoJob("job-missing", "owner-1",),).toBe(false,);
    expect(resumeVideoJob("job-resume", "owner-2",),).toBe(false,);
    expect(job.deferred,).toBe(true,);

    expect(resumeVideoJob("job-resume", "owner-1",),).toBe(true,);
    expect(job.deferred,).toBe(false,);
    expect(job.scheduledFor,).toBeNull();
    expect(resumeVideoJob("job-resume", "owner-1",),).toBe(false,);
  });

  test("markVideoJobRetried records the replacement id only for the owner", () => {
    const job = pendingJob("job-retry", "owner-1", 1,);
    storeVideoJob(job,);

    markVideoJobRetried("job-retry", "owner-2", "foreign-retry",);
    expect(job.retryOf,).toBeUndefined();
    markVideoJobRetried("job-retry", "owner-1", "retry-1",);
    expect(job.retryOf,).toBe("retry-1",);
    expect(() => markVideoJobRetried("missing", "owner-1", "retry-2",)).not.toThrow();
  });
});

describe("video job pump hold", () => {
  afterEach(() => {
    setVideoJobPumpHoldCheck(null,);
    __resetVideoJobsForTests();
  },);

  test("pumpDueVideoJobs does not resume due jobs while held", async () => {
    let resumed = 0;
    const job = pendingJob("job-held", "owner-1", 1,);
    job.deferred = true;
    job.scheduledFor = 10;
    job.resume = () => {
      resumed++;
    };

    storeVideoJob(job,);

    setVideoJobPumpHoldCheck(() => true);
    await pumpDueVideoJobs(100,);

    expect(resumed,).toBe(0,);
    expect(getVideoJob("job-held",)?.deferred,).toBe(true,);

    setVideoJobPumpHoldCheck(() => false);
    await pumpDueVideoJobs(100,);

    expect(resumed,).toBe(1,);
    expect(getVideoJob("job-held",)?.deferred,).toBe(false,);
  });
});

// ── Write-through journal (durable rows) ─────────────────────

// Journal round-trip: each test owns a per-test in-memory DB
// (`createTestDb`/`destroyTestDb`), wires the module-level job journal in
// `beforeEach` and unwires it in `afterEach`; the in-memory store reset in
// the top-level `beforeEach` still applies. Unique ids per test.
describe("video job store journal write-through", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    setJobJournal(createJobJournal(fixture.db,),);
  },);

  afterEach(async () => {
    setJobJournal(undefined,);
    await destroyTestDb(fixture,);
  },);

  const row = async (id: string,): Promise<Record<string, unknown> | undefined> =>
    (await fixture.db.selectFrom("background_jobs",).selectAll().where("id", "=", id,).execute())[0];

  test("create stores a durable row", async () => {
    storeVideoJob(pendingJob("jr-create", "owner-1", 1,),);
    await getJobJournal()!.flush();
    expect((await row("jr-create",))?.status,).toBe("pending",);
  });

  test("defer updates the row payload with deferred and scheduledFor", async () => {
    storeVideoJob(pendingJob("jr-defer", "owner-1", 1,),);
    const scheduledFor = Date.now() + 60_000;
    deferVideoJob("jr-defer", "owner-1", scheduledFor,);
    await getJobJournal()!.flush();

    const payload = JSON.parse(String((await row("jr-defer",))?.payload ?? "{}",),) as {
      deferred?: boolean;
      scheduledFor?: number;
    };

    expect(payload.deferred,).toBe(true,);
    expect(payload.scheduledFor,).toBe(scheduledFor,);
  });

  test("complete removes the durable row", async () => {
    storeVideoJob(pendingJob("jr-done", "owner-1", 1,),);
    expect(completeVideoJob("jr-done", ASSET,),).toBe(true,);
    await getJobJournal()!.flush();
    expect(await row("jr-done",),).toBeUndefined();
  });

  test("fail removes the durable row", async () => {
    storeVideoJob(pendingJob("jr-fail", "owner-1", 1,),);
    expect(failVideoJob("jr-fail", "boom", 502,),).toBe(true,);
    await getJobJournal()!.flush();
    expect(await row("jr-fail",),).toBeUndefined();
  });

  test("cancel removes the durable row", async () => {
    storeVideoJob(pendingJob("jr-cancel", "owner-1", 1,),);
    expect(cancelVideoJob("jr-cancel", "owner-1",),).toBe(true,);
    await getJobJournal()!.flush();
    expect(await row("jr-cancel",),).toBeUndefined();
  });
});
