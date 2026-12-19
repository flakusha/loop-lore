// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the boot restart-recovery registry.
 *
 * Part A exercises the runner with fake reconcilers and a capturing fake
 * logger (order, short-circuit on failure, logging contract). Part B runs the
 * real boot reconciler list against a migrated in-memory DB with one seeded
 * in-flight row per new store.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { mkdtemp, rm, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { EMOTION_AVATAR_JOB_KIND, } from "../characters/services/emotion-avatar-service/job-records";
import type { Config, } from "../config/schema";
import { FragmentOperation, FragmentStatus, GenerationStatus, SceneMode, SceneStatus, } from "../db/enums-generation";
import type { DB, } from "../db/schema";
import { clearRunJobs, getRunJob, } from "../generation/builder/run-job-store";
import { RESTART_INTERRUPTED_REASON, } from "../generation/cancellation-tracker/restart-reconcile";
import type { IvssRestartProvider, } from "../generation/ivss/restart-provider";
import { getJob as getMattingJob, } from "../generation/matting/job-store";
import type { MattingJobId, } from "../generation/matting/types";
import { __resetVideoJobsForTests, getVideoJob, } from "../generation/video-jobs";
import type { Logger, } from "../logger";
import { jobs, } from "../routes/export-sse/jobs";
import { INTERRUPTED_BY_RESTART, } from "../services/job-journal";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertGenerationAttempts,
  insertMessages,
  insertRequestResults,
  insertScenarioFragments,
  insertScenarios,
  insertScenarioScenes,
  insertUsers,
  insertWorlds,
} from "../test-utils/insert-helpers";
import {
  createBootReconcilers,
  type RestartContext,
  type RestartReconciler,
  runRestartRecovery,
} from "./restart-recovery";

interface LogCall {
  message: string;
  meta: Record<string, unknown>;
}

interface LoggerStub extends Logger {
  calls: LogCall[];
}

function makeLogger(): LoggerStub {
  const calls: LogCall[] = [];
  const stub: LoggerStub = {
    calls,
    trace: () => {},
    debug: () => {},
    info: (message, meta,) => {
      calls.push({ message: String(message,), meta: meta ?? {}, },);
    },
    warn: (message, meta,) => {
      calls.push({ message: String(message,), meta: meta ?? {}, },);
    },
    error: () => {},
    fatal: () => {},
    child: () => stub,
    addTransport: () => {},
    setBindings: () => {},
    setLevel: () => {},
    flush: async () => {},
  };

  return stub;
}

function fakeReconciler(
  id: string,
  interrupted: number,
  extra?: Record<string, number>,
): RestartReconciler {
  return {
    id,
    run: async () => ({ interrupted, ...extra, }),
  };
}

describe("runRestartRecovery", () => {
  const context = (logger: LoggerStub,): RestartContext => ({
    database: {} as Kysely<DB>,
    logger,
    instanceSlug: "instance-b",
  });

  test("runs reconcilers sequentially in list order and reports their counts", async () => {
    const logger = makeLogger();
    const events: string[] = [];
    const first: RestartReconciler = {
      id: "first",
      run: async () => {
        const { promise, resolve, } = Promise.withResolvers<void>();
        setTimeout(resolve, 20,);
        await promise;
        events.push("first",);
        return { interrupted: 2, extra: 5, };
      },
    };

    const second: RestartReconciler = {
      id: "second",
      run: async () => {
        events.push("second",);
        return { interrupted: 0, };
      },
    };

    const report = await runRestartRecovery(context(logger,), [first, second,],);

    expect(events,).toEqual(["first", "second",],);
    expect(report,).toEqual({
      first: { interrupted: 2, extra: 5, },
      second: { interrupted: 0, },
    },);

    const infos = logger.calls.filter((call,) => call.message === "restart recovery complete");
    expect(infos.length,).toBe(1,);
    expect(infos[0]!.meta,).toEqual({ ...report, instanceSlug: "instance-b", },);
    expect(logger.calls.some((call,) => call.message === "restart recovery interrupted in-flight work"),).toBe(true,);
  });

  test("a rejecting reconciler propagates and later reconcilers never run", async () => {
    const logger = makeLogger();
    const failure = new Error("dead store",);
    let secondRan = false;
    const failing: RestartReconciler = {
      id: "failing",
      run: async () => {
        throw failure;
      },
    };

    const second: RestartReconciler = {
      id: "second",
      run: async () => {
        secondRan = true;
        return { interrupted: 0, };
      },
    };

    await expect(runRestartRecovery(context(logger,), [failing, second,],),).rejects.toBe(failure,);
    expect(secondRan,).toBe(false,);
  });

  test("logs no warn line when every interrupted count is zero", async () => {
    const logger = makeLogger();
    await runRestartRecovery(context(logger,), [fakeReconciler("a", 0,),],);
    expect(logger.calls.filter((call,) => call.message === "restart recovery complete").length,).toBe(1,);
    expect(logger.calls.some((call,) => call.message === "restart recovery interrupted in-flight work"),).toBe(false,);
  });

  test("an empty list resolves to an empty report and still logs the info line", async () => {
    const logger = makeLogger();
    const report = await runRestartRecovery(context(logger,), [],);
    expect(report,).toEqual({},);
    expect(logger.calls.filter((call,) => call.message === "restart recovery complete").length,).toBe(1,);
  });
});

describe("createBootReconcilers", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  test("registers exactly the six boot sweeps in order", () => {
    expect(createBootReconcilers({ config: {} as Config, },).map((reconciler,) => reconciler.id),).toEqual([
      "emotion-avatar-jobs",
      "generation-attempts",
      "interrupted-jobs",
      "request-results",
      "ivss-fragments",
      "story-turns",
    ],);
  });

  test("sweeps one seeded in-flight row per store to a terminal failed state", async () => {
    // FK parents for generation_attempts: users → chats → actors → messages.
    const userId = await insertUsers(db, "test", "Test",);
    const chatId = await insertChats(db, "Test Chat", userId,);
    const actorId = await insertActors(db, "AI",);
    const messageId = await insertMessages(db, chatId, actorId, "assistant", "",);
    const attemptId = await insertGenerationAttempts(
      db,
      chatId,
      messageId,
      actorId,
      "key-1",
      "test-model",
      "test",
      { status: GenerationStatus.Streaming, step_index: 0, total_steps: 1, },
    );

    const requestId = await insertRequestResults(
      db,
      "POST",
      "/api/x",
      "pending",
      new Date().toISOString(),
      { user_id: userId, },
    );

    const ownerId = await insertUsers(db, "owner-1", "Owner",);
    const worldId = await insertWorlds(db, ownerId, "World",);
    const scenarioId = await insertScenarios(db, worldId, ownerId, "Scenario",);
    const sceneId = await insertScenarioScenes(db, scenarioId, {
      mode: SceneMode.Image,
      status: SceneStatus.Rendering,
    },);

    const fragmentId = await insertScenarioFragments(
      db,
      sceneId,
      FragmentOperation.Render,
      "h3-local",
      "sha256:abc",
      { status: FragmentStatus.Queued, error: null, },
    );

    const logger = makeLogger();
    const report = await runRestartRecovery(
      { database: db, logger, instanceSlug: null, },
      createBootReconcilers({ config: {} as Config, },),
    );

    const attempt = await db.selectFrom("generation_attempts",).selectAll()
      .where("id", "=", attemptId,).executeTakeFirstOrThrow();

    expect(attempt.status,).toBe(GenerationStatus.Failed,);
    expect(attempt.error_message,).toBe(RESTART_INTERRUPTED_REASON,);
    const request = await db.selectFrom("request_results",).selectAll()
      .where("id", "=", requestId,).executeTakeFirstOrThrow();

    expect(request.status,).toBe("failed",);
    expect(request.error,).toBe(RESTART_INTERRUPTED_REASON,);
    const fragment = await db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Failed,);
    expect(fragment.error,).toBe(RESTART_INTERRUPTED_REASON,);

    expect(report["emotion-avatar-jobs"],).toEqual({ cached: 0, interrupted: 0, },);
    expect(report["generation-attempts"],).toEqual({ interrupted: 1, },);
    expect(report["request-results"],).toEqual({ interrupted: 1, },);
    expect(report["ivss-fragments"],).toEqual({ interrupted: 1, adopted: 0, scenesFailed: 1, },);
    expect(logger.calls.some((call,) => call.message === "restart recovery interrupted in-flight work"),).toBe(true,);

    const second = await runRestartRecovery(
      { database: db, logger, instanceSlug: null, },
      createBootReconcilers({ config: {} as Config, },),
    );

    expect(second["emotion-avatar-jobs"]?.interrupted,).toBe(0,);
    expect(second["generation-attempts"]?.interrupted,).toBe(0,);
    expect(second["request-results"]?.interrupted,).toBe(0,);
    expect(second["ivss-fragments"]?.interrupted,).toBe(0,);
  });

  // Sibling-instance regression (modelled on BUG-harness-queue-boot-recovery-
  // fails-other-instances-inflight-t): on a shared database, instance-b's
  // boot sweep must fail b's rows plus ownerless rows and leave instance-a's
  // in-flight rows byte-identical; a later boot of instance-a then sweeps them.
  test("a booting instance fails only its own and ownerless in-flight rows", async () => {
    const userId = await insertUsers(db, "regression", "Regression",);
    const chatId = await insertChats(db, "Regression Chat", userId,);
    const actorId = await insertActors(db, "Regression AI",);
    const messageId = await insertMessages(db, chatId, actorId, "assistant", "",);
    const ownerId = await insertUsers(db, "regression-owner", "Owner",);
    const worldId = await insertWorlds(db, ownerId, "World",);
    const scenarioId = await insertScenarios(db, worldId, ownerId, "Scenario",);
    const sceneA = await insertScenarioScenes(db, scenarioId, {
      mode: SceneMode.Image,
      status: SceneStatus.Rendering,
    },);

    const sceneB = await insertScenarioScenes(db, scenarioId, {
      mode: SceneMode.Image,
      status: SceneStatus.Rendering,
    },);

    const sceneOrphan = await insertScenarioScenes(db, scenarioId, {
      mode: SceneMode.Image,
      status: SceneStatus.Rendering,
    },);

    const seedAttempt = async (
      id: string,
      status: GenerationStatus,
      ownerSlug: string | null,
    ): Promise<void> => {
      await insertGenerationAttempts(db, chatId, messageId, actorId, `key-${id}`, "test-model", "test", {
        id,
        status,
        step_index: 0,
        total_steps: 1,
      },);

      await db.updateTable("generation_attempts",).set({ owner_slug: ownerSlug, },)
        .where("id", "=", id,).execute();
    };

    const seedRequest = async (id: string, ownerSlug: string | null,): Promise<void> => {
      await insertRequestResults(db, "POST", "/api/x", "pending", new Date().toISOString(), {
        id,
        user_id: userId,
      },);

      await db.updateTable("request_results",).set({ owner_slug: ownerSlug, },)
        .where("id", "=", id,).execute();
    };

    const seedFragment = async (sceneId: string, ownerSlug: string | null,): Promise<string> => {
      const id = await insertScenarioFragments(
        db,
        sceneId,
        FragmentOperation.Render,
        "h3-local",
        "sha256:abc",
        { status: FragmentStatus.Running, error: null, },
      );

      await db.updateTable("scenario_fragments",).set({ owner_slug: ownerSlug, },)
        .where("id", "=", id,).execute();

      return id;
    };

    const seedEmotionJob = async (id: string, ownerSlug: string | null,): Promise<void> => {
      const emotionActorId = await insertActors(db, `regression-${id}`,);
      await db.insertInto("generation_jobs",).values({
        id,
        kind: EMOTION_AVATAR_JOB_KIND,
        actor_id: emotionActorId,
        status: "running",
        payload: "{}",
        results: "[]",
        started_at: new Date().toISOString(),
        owner_slug: ownerSlug,
      },).execute();
    };

    await seedAttempt("att-a", GenerationStatus.Streaming, "instance-a",);
    await seedAttempt("att-b", GenerationStatus.Streaming, "instance-b",);
    await seedAttempt("att-orphan", GenerationStatus.Streaming, null,);
    await seedRequest("req-a", "instance-a",);
    await seedRequest("req-b", "instance-b",);
    await seedRequest("req-orphan", null,);
    const fragmentA = await seedFragment(sceneA, "instance-a",);
    const fragmentB = await seedFragment(sceneB, "instance-b",);
    const fragmentOrphan = await seedFragment(sceneOrphan, null,);
    await seedEmotionJob("job-a", "instance-a",);
    await seedEmotionJob("job-b", "instance-b",);
    await seedEmotionJob("job-orphan", null,);

    // Snapshots prove byte-identical survival, counters included.
    const snapshot = async (id: string,): Promise<Record<string, unknown>> =>
      await db.selectFrom("generation_attempts",).selectAll().where("id", "=", id,)
        .executeTakeFirstOrThrow();

    const attemptABefore = await snapshot("att-a",);
    const requestABefore = await db.selectFrom("request_results",).selectAll()
      .where("id", "=", "req-a",).executeTakeFirstOrThrow();

    const fragmentABefore = await db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", fragmentA,).executeTakeFirstOrThrow();

    const jobABefore = await db.selectFrom("generation_jobs",).selectAll()
      .where("id", "=", "job-a",).executeTakeFirstOrThrow();

    await runRestartRecovery(
      { database: db, logger: makeLogger(), instanceSlug: "instance-b", },
      createBootReconcilers({ config: {} as Config, },),
    );

    // a's rows untouched, every counter intact.
    expect(await snapshot("att-a",),).toEqual(attemptABefore,);
    expect(
      await db.selectFrom("request_results",).selectAll().where("id", "=", "req-a",)
        .executeTakeFirstOrThrow(),
    ).toEqual(requestABefore,);

    expect(
      await db.selectFrom("scenario_fragments",).selectAll().where("id", "=", fragmentA,)
        .executeTakeFirstOrThrow(),
    ).toEqual(fragmentABefore,);

    expect(
      await db.selectFrom("generation_jobs",).selectAll().where("id", "=", "job-a",)
        .executeTakeFirstOrThrow(),
    ).toEqual(jobABefore,);

    // b's and the ownerless rows terminal.
    expect((await snapshot("att-b",)).status,).toBe(GenerationStatus.Failed,);
    expect((await snapshot("att-orphan",)).status,).toBe(GenerationStatus.Failed,);
    expect(
      (await db.selectFrom("request_results",).selectAll().where("id", "=", "req-b",).executeTakeFirstOrThrow()).status,
    ).toBe("failed",);

    expect(
      (await db.selectFrom("request_results",).selectAll().where("id", "=", "req-orphan",).executeTakeFirstOrThrow())
        .status,
    ).toBe("failed",);

    expect(
      (await db.selectFrom("scenario_fragments",).selectAll().where("id", "=", fragmentB,).executeTakeFirstOrThrow())
        .status,
    ).toBe(FragmentStatus.Failed,);

    expect(
      (await db.selectFrom("scenario_fragments",).selectAll().where("id", "=", fragmentOrphan,)
        .executeTakeFirstOrThrow()).status,
    ).toBe(FragmentStatus.Failed,);

    expect(
      (await db.selectFrom("generation_jobs",).selectAll().where("id", "=", "job-b",).executeTakeFirstOrThrow()).status,
    ).toBe("failed",);

    expect(
      (await db.selectFrom("generation_jobs",).selectAll().where("id", "=", "job-orphan",).executeTakeFirstOrThrow())
        .status,
    ).toBe("failed",);

    await runRestartRecovery(
      { database: db, logger: makeLogger(), instanceSlug: "instance-a", },
      createBootReconcilers({ config: {} as Config, },),
    );

    expect((await snapshot("att-a",)).status,).toBe(GenerationStatus.Failed,);
    expect(
      (await db.selectFrom("request_results",).selectAll().where("id", "=", "req-a",).executeTakeFirstOrThrow()).status,
    ).toBe("failed",);

    expect(
      (await db.selectFrom("scenario_fragments",).selectAll().where("id", "=", fragmentA,).executeTakeFirstOrThrow())
        .status,
    ).toBe(FragmentStatus.Failed,);

    expect(
      (await db.selectFrom("generation_jobs",).selectAll().where("id", "=", "job-a",).executeTakeFirstOrThrow()).status,
    ).toBe("failed",);
  });
});

// ── Five-sweep order + journaled-video end-to-end ────────────

// The `interrupted-jobs` sweep must sit between `generation-attempts` and
// `request-results` (a resumed parked video job keeps its mirrored
// request_results row pending; ordering is the contract that makes the
// NOT EXISTS carve-out in src/async/restart-reconcile.ts see live rows).
describe("interrupted-jobs sweep", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  const reconcilers = () =>
    createBootReconcilers({ config: { assets: { uploadDir: "/tmp/test-uploads", }, } as Config, },);

  test("registers exactly the six boot sweeps in order", () => {
    expect(reconcilers().map((reconciler,) => reconciler.id),).toEqual([
      "emotion-avatar-jobs",
      "generation-attempts",
      "interrupted-jobs",
      "request-results",
      "ivss-fragments",
      "story-turns",
    ],);
  });

  const seedJournalRow = async (id: string, payload: unknown,): Promise<void> => {
    await db.insertInto("background_jobs",).values({
      id,
      kind: "video",
      owner_id: "user-1",
      owner_slug: null,
      status: "pending",
      payload: JSON.stringify(payload,),
      created_at: "2026-11-27T11:00:00.000Z",
      updated_at: "2026-11-27T11:00:00.000Z",
    },).execute();
  };

  const parkedRecord = (id: string,): Record<string, unknown> => ({
    id,
    ownerId: "user-1",
    status: "pending",
    request: { prompt: "a cat", },
    providers: [],
    deadline: Date.now() + 60_000,
    createdAt: Date.now(),
    deferred: true,
    scheduledFor: Date.now() + 60_000,
  });

  const runningRecord = (id: string,): Record<string, unknown> => ({
    id,
    ownerId: "user-1",
    status: "pending",
    request: { prompt: "a dog", },
    providers: [],
    deadline: Date.now() + 60_000,
    createdAt: Date.now(),
  });

  test("a parked journaled job resumes and keeps its request row pending; a running one fails both", async () => {
    __resetVideoJobsForTests();
    // Request rows mirrored by the video job ids (video request mirror).
    await insertRequestResults(db, "POST", "/api/v1/generation/video", "pending", "2026-11-27T11:00:00.000Z", {
      id: "e2e-parked",
      user_id: "user-1",
    },);

    await insertRequestResults(db, "POST", "/api/v1/generation/video", "pending", "2026-11-27T11:00:01.000Z", {
      id: "e2e-running",
      user_id: "user-1",
    },);

    await seedJournalRow("e2e-parked", parkedRecord("e2e-parked",),);
    await seedJournalRow("e2e-running", runningRecord("e2e-running",),);

    await runRestartRecovery(
      { database: db, logger: makeLogger(), instanceSlug: null, },
      reconcilers(),
    );

    // Parked job: back in the store, still deferred, request row still pending.
    const parked = getVideoJob("e2e-parked",);
    expect(parked?.status,).toBe("pending",);
    expect(parked?.deferred,).toBe(true,);
    expect(typeof parked?.resume,).toBe("function",);
    const parkedRequest = await db.selectFrom("request_results",).selectAll()
      .where("id", "=", "e2e-parked",).executeTakeFirstOrThrow();

    expect(parkedRequest.status,).toBe("pending",);

    // Running job: terminal failed, request row failed.
    const running = getVideoJob("e2e-running",);
    expect(running?.status,).toBe("failed",);
    expect(running?.error,).toBe(INTERRUPTED_BY_RESTART,);
    const runningRequest = await db.selectFrom("request_results",).selectAll()
      .where("id", "=", "e2e-running",).executeTakeFirstOrThrow();

    expect(runningRequest.status,).toBe("failed",);

    __resetVideoJobsForTests();
  });
});

describe("interrupted-jobs all four kinds", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
    __resetVideoJobsForTests();
    clearRunJobs();
  },);

  afterEach(async () => {
    __resetVideoJobsForTests();
    clearRunJobs();
    await destroyTestDb(fixture,);
  },);

  const reconcilers = () =>
    createBootReconcilers({ config: { assets: { uploadDir: "/tmp/test-uploads", }, } as Config, },);

  test("one journaled in-flight row per kind ends failed with rows gone", async () => {
    __resetVideoJobsForTests();
    clearRunJobs();
    const runningVideo = {
      id: "e2e4-video",
      ownerId: "user-1",
      status: "pending",
      request: { prompt: "a cat", },
      providers: [],
      deadline: Date.now() + 60_000,
      createdAt: Date.now(),
    };

    const matting = {
      id: "e2e4-matting",
      assetId: "asset-x",
      ownerId: "user-1",
      providerName: "rembg-local",
      status: "running",
      previousStatus: "raw",
      startedAt: new Date().toISOString(),
    };

    const builderRun = {
      id: "e2e4-builder",
      ownerId: "user-1",
      chainId: "chain-1",
      status: "running",
      totalSteps: 2,
      completedSteps: 0,
    };

    const exportJob = {
      id: "e2e4-export",
      userId: "user-1",
      status: "processing",
      progress: 1,
      total: 5,
      currentStep: "Exporting chats...",
      createdAt: new Date().toISOString(),
    };

    for (
      const [kind, payload,] of [
        ["video", runningVideo,],
        ["matting", matting,],
        ["builder_run", builderRun,],
        ["export_sse", exportJob,],
      ] as const
    ) {
      await db.insertInto("background_jobs",).values({
        id: payload.id,
        kind,
        owner_id: "user-1",
        owner_slug: null,
        status: "in_flight",
        payload: JSON.stringify(payload,),
        created_at: "2026-11-27T11:00:00.000Z",
        updated_at: "2026-11-27T11:00:00.000Z",
      },).execute();
    }

    const report = await runRestartRecovery(
      { database: db, logger: makeLogger(), instanceSlug: null, },
      reconcilers(),
    );

    expect(report["interrupted-jobs"],).toEqual({ interrupted: 4, resumed: 0, invalid: 0, },);
    expect(getVideoJob("e2e4-video",)?.status,).toBe("failed",);
    expect(getVideoJob("e2e4-video",)?.error,).toBe(INTERRUPTED_BY_RESTART,);
    expect(getRunJob("e2e4-builder",)?.status,).toBe("failed",);
    expect(getRunJob("e2e4-builder",)?.error,).toBe(INTERRUPTED_BY_RESTART,);
    expect(jobs.get("e2e4-export",)?.status,).toBe("failed",);
    expect(jobs.get("e2e4-export",)?.error,).toBe(INTERRUPTED_BY_RESTART,);
    const mattingJob = getMattingJob("e2e4-matting" as MattingJobId,);
    expect(mattingJob?.status,).toBe("failed",);
    expect(mattingJob?.error,).toBe(INTERRUPTED_BY_RESTART,);

    const left = await db.selectFrom("background_jobs",).selectAll().execute();
    expect(left,).toEqual([],);
    __resetVideoJobsForTests();
    clearRunJobs();
  });
});

describe("ivss-fragments with an injected provider", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;
  let uploadDir: string;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
    uploadDir = await mkdtemp(join(tmpdir(), "ivss-boot-",),);
  },);

  afterEach(async () => {
    await rm(uploadDir, { recursive: true, force: true, },);
    await destroyTestDb(fixture,);
  },);

  const fakeProvider: IvssRestartProvider = {
    poll: async () => ({
      done: true,
      refs: [
        { kind: "video", file: { filename: "clip.webm", }, },
        { kind: "other", file: { filename: "h3-state.safetensors", }, },
      ],
    }),
    downloadFile: async (file,) => Buffer.from(`bytes:${file.filename}`,),
    // Read at call time: beforeEach assigns the per-test temp dir.
    get uploadDir() {
      return uploadDir;
    },
  };

  test("a finished render is adopted and the report carries the counter", async () => {
    const ownerId = await insertUsers(db, "boot-owner", "Owner",);
    const worldId = await insertWorlds(db, ownerId, "World",);
    const scenarioId = await insertScenarios(db, worldId, ownerId, "Scenario",);
    const sceneId = await insertScenarioScenes(db, scenarioId, {
      mode: SceneMode.Image,
      status: SceneStatus.Rendering,
    },);

    const fragmentId = await insertScenarioFragments(
      db,
      sceneId,
      FragmentOperation.Render,
      "h3-local",
      "sha256:abc",
      { status: FragmentStatus.Running, provider_job_id: "prompt-boot", },
    );

    const report = await runRestartRecovery(
      { database: db, logger: makeLogger(), instanceSlug: null, },
      createBootReconcilers({ config: {} as Config, ivssProvider: fakeProvider, },),
    );

    expect(report["ivss-fragments"],).toEqual({ interrupted: 0, adopted: 1, scenesFailed: 0, },);
    const fragment = await db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Completed,);
    expect(fragment.output_asset_id,).not.toBeNull();
    const scene = await db.selectFrom("scenario_scenes",).selectAll()
      .where("id", "=", sceneId,).executeTakeFirstOrThrow();

    expect(scene.status,).toBe(SceneStatus.Ready,);
  });

  test("without a provider the report carries no adopted adoption", async () => {
    const ownerId = await insertUsers(db, "boot-owner2", "Owner",);
    const worldId = await insertWorlds(db, ownerId, "World",);
    const scenarioId = await insertScenarios(db, worldId, ownerId, "Scenario",);
    const sceneId = await insertScenarioScenes(db, scenarioId, {
      mode: SceneMode.Image,
      status: SceneStatus.Rendering,
    },);

    await insertScenarioFragments(
      db,
      sceneId,
      FragmentOperation.Render,
      "h3-local",
      "sha256:abc",
      { status: FragmentStatus.Queued, provider_job_id: "prompt-boot-2", },
    );

    const report = await runRestartRecovery(
      { database: db, logger: makeLogger(), instanceSlug: null, },
      createBootReconcilers({ config: {} as Config, },),
    );

    expect(report["ivss-fragments"],).toEqual({ interrupted: 1, adopted: 0, scenesFailed: 1, },);
  });
});
