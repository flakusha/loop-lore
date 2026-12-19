// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for boot restore of journaled video jobs.
 *
 * Resource contract: every test owns a per-test in-memory DB via
 * `createTestDb()` in `beforeEach` + `destroyTestDb(fixture)` in
 * `afterEach`; the video store is reset (`__resetVideoJobsForTests`) and the
 * module-level job journal wired to the test DB in `beforeEach`, unwired in
 * `afterEach`. Unique job ids; no render is ever pumped — the parked job's
 * `resume` closure is only asserted to exist, never invoked.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { createJobJournal, getJobJournal, INTERRUPTED_BY_RESTART, setJobJournal, } from "../services/job-journal";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { NEVER_DISCARDED, } from "./cancellation-actions/side-effects";
import { handleVideoGenerationStatus, } from "./video-gen-status";
import {
  isVideoJobRecord,
  journalVideoJob,
  releaseVideoJob,
  reviveVideoJob,
  toVideoJobRecord,
  type VideoJobRecord,
} from "./video-job-record";
import { restoreVideoJob, } from "./video-job-recovery";
import {
  __resetVideoJobsForTests,
  failVideoJob,
  getVideoJob,
  type VideoJob,
} from "./video-jobs";

const config = {
  assets: { uploadDir: "/tmp/test-uploads", },
} as unknown as Config;

function record(id: string, overrides: Partial<VideoJobRecord> = {},): VideoJobRecord {
  return {
    id,
    ownerId: "user-1",
    status: "pending",
    request: { prompt: "a cat", },
    providers: [],
    deadline: 1000,
    createdAt: 1,
    ...overrides,
  };
}

async function durableRow(db: Kysely<DB>, id: string,): Promise<Record<string, unknown> | undefined> {
  const rows = await db.selectFrom("background_jobs",).selectAll().where("id", "=", id,).execute();
  return rows[0];
}

describe("restoreVideoJob", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    __resetVideoJobsForTests();
    setJobJournal(createJobJournal(fixture.db,),);
  },);

  afterEach(async () => {
    setJobJournal(undefined,);
    await destroyTestDb(fixture,);
  },);

  test("a parked deferred record is resumed with its closure armed and row kept", async () => {
    const parked = record("vr-parked", {
      deferred: true,
      scheduledFor: Date.now() + 60_000,
      providers: [
        {
          name: "p1",
          baseUrl: "http://x",
          apiFamily: "comfyui" as never,
          workflow: "w",
          timeout: 1,
          generationTimeout: 3000,
        },
      ],
    },);

    const outcome = restoreVideoJob(parked, { config, database: fixture.db, },);
    await getJobJournal()!.flush();

    expect(outcome,).toBe("resumed",);
    const job = getVideoJob("vr-parked",);
    expect(job?.status,).toBe("pending",);
    expect(job?.deferred,).toBe(true,);
    expect(typeof job?.resume,).toBe("function",);
    expect(await durableRow(fixture.db, "vr-parked",),).toBeDefined();
    // Never pumped into a real render.
    expect(job?.started,).toBeUndefined();
  });

  test("a non-deferred pending record fails with INTERRUPTED_BY_RESTART and loses its row", async () => {
    const outcome = restoreVideoJob(record("vr-running",), { config, database: fixture.db, },);
    await getJobJournal()!.flush();
    expect(outcome,).toBe("interrupted",);

    const job = getVideoJob("vr-running",);
    expect(job?.status,).toBe("failed",);
    expect(job?.error,).toBe(INTERRUPTED_BY_RESTART,);
    expect(job?.errorStatus,).toBe(500,);
    expect(await durableRow(fixture.db, "vr-running",),).toBeUndefined();
  });

  test("a deferred-but-started record fails with INTERRUPTED_BY_RESTART", async () => {
    const started = record("vr-started", { deferred: true, scheduledFor: 1, started: true, },);
    const outcome = restoreVideoJob(started, { config, database: fixture.db, },);
    await getJobJournal()!.flush();
    expect(outcome,).toBe("interrupted",);
    expect(getVideoJob("vr-started",)?.status,).toBe("failed",);
    expect(await durableRow(fixture.db, "vr-started",),).toBeUndefined();
  });

  test("record helpers strip secrets and closures; journal glue writes and releases", async () => {
    const job: VideoJob = {
      ...record("vr-record",),
      providers: [{
        name: "p",
        baseUrl: "http://x",
        apiFamily: "comfyui" as never,
        workflow: "w",
        timeout: 1,
        generationTimeout: 2,
        apiKey: "secret",
      },],
      cancel: () => {},
      resume: () => {},
      discarded: true,
    };

    const snap = toVideoJobRecord(job,);
    expect("cancel" in snap ? snap.cancel : undefined,).toBeUndefined();
    expect("resume" in snap ? snap.resume : undefined,).toBeUndefined();
    expect("apiKey" in snap.providers[0]!,).toBe(false,);
    expect(reviveVideoJob(snap,).id,).toBe("vr-record",);
    expect(snap.discarded,).toBe(true,);
    expect(reviveVideoJob(snap,).discarded,).toBe(true,);
    expect(isVideoJobRecord({ ...record("ok",), discarded: "yes", },),).toBe(false,);

    setJobJournal(createJobJournal(fixture.db,),);
    journalVideoJob(job,);
    await getJobJournal()!.flush();
    const rows = await fixture.db.selectFrom("background_jobs",).selectAll().where("id", "=", "vr-record",).execute();
    expect(rows,).toHaveLength(1,);
    releaseVideoJob("vr-record",);
    await getJobJournal()!.flush();
    expect(
      await fixture.db.selectFrom("background_jobs",).selectAll().where("id", "=", "vr-record",).execute(),
    ).toEqual([],);

    setJobJournal(undefined,);
  });

  test("the shared never-discarded handle never reports discarded", () => {
    expect(NEVER_DISCARDED.isDiscarded(),).toBe(false,);
  });

  test("the guard rejects malformed payloads", () => {
    expect(isVideoJobRecord(null,),).toBe(false,);
    expect(isVideoJobRecord({},),).toBe(false,);
    expect(isVideoJobRecord(record("ok", { status: "exploded" as VideoJob["status"], },),),).toBe(false,);
    expect(isVideoJobRecord(record("ok", { providers: "nope" as unknown as VideoJobRecord["providers"], },),),).toBe(
      false,
    );

    expect(isVideoJobRecord(record("ok", { deadline: "later" as unknown as number, },),),).toBe(false,);
    expect(isVideoJobRecord(record("ok",),),).toBe(true,);
  });

  test("a resumed job that later fails releases its own durable row", async () => {
    const parked = record("vr-latefail", { deferred: true, scheduledFor: Date.now() + 60_000, },);
    restoreVideoJob(parked, { config, database: fixture.db, },);
    setJobJournal(createJobJournal(fixture.db,),);
    expect(failVideoJob("vr-latefail", "boom", 500,),).toBe(true,);
    await getJobJournal()!.flush();
    expect(await durableRow(fixture.db, "vr-latefail",),).toBeUndefined();
  });
});

describe("the status poll after a restart", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    __resetVideoJobsForTests();
    setJobJournal(createJobJournal(fixture.db,),);
  },);

  afterEach(async () => {
    setJobJournal(undefined,);
    await destroyTestDb(fixture,);
  },);

  test("returns terminal failed for a restored running job", async () => {
    const outcome = restoreVideoJob(record("vr-poll",), { config, database: fixture.db, },);
    await getJobJournal()!.flush();
    expect(outcome,).toBe("interrupted",);

    const res = await handleVideoGenerationStatus("vr-poll", fixture.db, "user-1",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: { status: string; code?: number; error?: string } };
    expect(body.data.status,).toBe("failed",);
    expect(body.data.code,).toBe(500,);
  });
});
