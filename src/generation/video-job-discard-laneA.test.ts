// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Lane A regression tests for video job eviction and resume discard binding.
 *
 * Resource contract: per-test in-memory DB via createTestDb/destroyTestDb,
 * video store reset in beforeEach/afterEach, cancellation tracker maps
 * cleared in afterEach, unique ids, no ports, no wall-clock waits. Module
 * mocks (engine, persist, delete) follow the repo's ISOLATED guard so shared
 * runs skip instead of leaking stubs.
 */
import { afterEach, beforeEach, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import * as realAssetsService from "../assets/service";
import * as realAssetsDelete from "../assets/service/delete";
import type { Config, } from "../config/schema";
import { CancelReason, CancelSource, GenerationStatus, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";
import { cancelGeneration, } from "./cancellation-actions/cancel";
import {
  type DiscardOnCancelHandle,
  NEVER_DISCARDED,
  registerDiscardOnCancel,
} from "./cancellation-actions/side-effects";
import { activeGenerations, chatToAttempt, } from "./cancellation-tracker";
import type { ActiveGeneration, } from "./cancellation-tracker/types";
import * as realVideoEngine from "./video-engine";
import type { VideoGenOutcome, } from "./video-engine";
import type * as videoGenSettle from "./video-gen-settle";
import type * as videoJobRecovery from "./video-job-recovery";
import type * as videoJobsModule from "./video-jobs";

const OK_OUTCOME = (): VideoGenOutcome => ({
  ok: true,
  buffer: Buffer.from("laneA-clip",),
  mimeType: "video/mp4",
  providerId: "laneA:test",
});

let engineHandler: () => Promise<VideoGenOutcome> = async () => OK_OUTCOME();
let engineStarted = Promise.withResolvers<void>();
let renderSettled = Promise.withResolvers<void>();
let persistCalls = 0;
let cancelPromptCalls = 0;

if (ISOLATED) {
  mock.module("./video-engine", () => ({
    ...realVideoEngine,
    generateVideoWithFailover: () => engineHandler(),
    cancelActiveVideoPrompt: async () => {
      cancelPromptCalls += 1;
      renderSettled.resolve();
    },
  }),);

  mock.module("../assets/service", () => ({
    ...realAssetsService,
    persistGeneratedImages: async () => {
      persistCalls += 1;
      renderSettled.resolve();
      return [{
        asset: { id: "laneA-asset", filename: "laneA.mp4", mime_type: "video/mp4", },
        duplicate: false,
      },];
    },
  }),);

  mock.module("../assets/service/delete", () => ({
    ...realAssetsDelete,
    deleteAsset: async () => true,
  }),);
}

let startVideoRender: typeof videoGenSettle.startVideoRender;
let restoreVideoJob: typeof videoJobRecovery.restoreVideoJob;
let storeVideoJob: typeof videoJobsModule.storeVideoJob;
let getVideoJob: typeof videoJobsModule.getVideoJob;
let pumpDueVideoJobs: typeof videoJobsModule.pumpDueVideoJobs;
let __resetVideoJobsForTests: typeof videoJobsModule.__resetVideoJobsForTests;
let VIDEO_JOB_STORE_MAX: typeof videoJobsModule.VIDEO_JOB_STORE_MAX;

// Dynamic imports cannot be static here: mock.module must register before
// the SUT modules evaluate (test loading-boundary exception; see
// video-gen-route.test.ts).
if (ISOLATED) {
  ({ startVideoRender, } = await import("./video-gen-settle"));
  ({ restoreVideoJob, } = await import("./video-job-recovery"));
  ({
    __resetVideoJobsForTests,
    getVideoJob,
    pumpDueVideoJobs,
    storeVideoJob,
    VIDEO_JOB_STORE_MAX,
  } = await import("./video-jobs"));
}

const config = { assets: { uploadDir: "/tmp/laneA-uploads", }, } as unknown as Config;

function activate(attemptId: string, chatId: string,): void {
  const active = {
    attemptId,
    chatId,
    status: GenerationStatus.Streaming,
    abortController: new AbortController(),
    repetitionDetector: { getBufferText: () => "", },
    sideEffectJobs: undefined,
    events: undefined,
  } as unknown as ActiveGeneration;

  activeGenerations.set(attemptId, active,);
  chatToAttempt.set(chatId, attemptId,);
}

function pendingJob(id: string, overrides: Partial<videoJobsModule.VideoJob> = {},): videoJobsModule.VideoJob {
  return {
    id,
    ownerId: "laneA-user",
    status: "pending",
    request: { prompt: "a clip", },
    providers: [],
    deadline: Date.now() + 60_000,
    createdAt: Date.now(),
    ...overrides,
  };
}

function renderDeps(database: Kysely<DB>, discard: DiscardOnCancelHandle,) {
  return {
    generationTimeout: 5_000,
    resolveApiKey: async () => undefined,
    database,
    uploadDir: "/tmp/laneA-uploads",
    discard,
    queueDecision: {
      action: "admit" as const,
      reason: "slots-available" as const,
      waitMs: 0,
      retryAfterMs: 0,
    },
  };
}

async function drainMicrotasks(condition: () => boolean,): Promise<void> {
  for (let i = 0; i < 100 && !condition(); i += 1) {
    await Promise.resolve();
  }
}

describeOrSkip("video job discard binding — lane A", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    __resetVideoJobsForTests();
    activeGenerations.clear();
    chatToAttempt.clear();
    engineHandler = async () => OK_OUTCOME();
    engineStarted = Promise.withResolvers<void>();
    renderSettled = Promise.withResolvers<void>();
    persistCalls = 0;
    cancelPromptCalls = 0;
  },);

  afterEach(async () => {
    activeGenerations.clear();
    chatToAttempt.clear();
    __resetVideoJobsForTests();
    await destroyTestDb(fixture,);
  },);

  test("evicting a pending job at the cap stops its render without persisting", async () => {
    const outcomeDeferred = Promise.withResolvers<VideoGenOutcome>();
    engineHandler = () => {
      engineStarted.resolve();
      return outcomeDeferred.promise;
    };

    const victim = pendingJob("laneA-evict-victim",);
    storeVideoJob(victim,);
    startVideoRender(victim, renderDeps(fixture.db, NEVER_DISCARDED,),);
    await engineStarted.promise;

    for (let i = 0; i < VIDEO_JOB_STORE_MAX; i += 1) {
      storeVideoJob(pendingJob(`laneA-burst-${i}`, { createdAt: Date.now() + i, },),);
    }

    expect(getVideoJob("laneA-evict-victim",),).toBeUndefined();

    outcomeDeferred.resolve(OK_OUTCOME(),);
    await renderSettled.promise;

    expect(persistCalls,).toBe(0,);
    expect(cancelPromptCalls,).toBeGreaterThan(0,);
  });

  test("a resumed deferred job cancels when the current chat attempt stops", async () => {
    const chatId = `laneA-chat-${randomUUID()}`;
    const jobId = `laneA-deferred-${randomUUID()}`;

    const attemptA = randomUUID();
    activate(attemptA, chatId,);
    const stale = registerDiscardOnCancel(chatId, "other", jobId,);
    // Attempt A settles normally; its registered handle can never trip again.
    activeGenerations.delete(attemptA,);
    chatToAttempt.delete(chatId,);

    const attemptB = randomUUID();
    activate(attemptB, chatId,);

    const job = pendingJob(jobId, { chatId, deferred: true, scheduledFor: 1, },);
    storeVideoJob(job,);
    startVideoRender(job, renderDeps(fixture.db, stale,),);
    engineHandler = async () => {
      cancelGeneration({
        attemptId: attemptB,
        reason: CancelReason.UserCancel,
        source: CancelSource.User,
        detail: "stop",
      },);

      return OK_OUTCOME();
    };

    await pumpDueVideoJobs(Date.now(),);
    await renderSettled.promise;
    await drainMicrotasks(() => getVideoJob(jobId,)?.status !== "pending");

    expect(getVideoJob(jobId,)?.status,).toBe("failed",);
    expect(getVideoJob(jobId,)?.errorStatus,).toBe(499,);
    expect(persistCalls,).toBe(0,);
  });

  test("a boot-restored job cancels when the chat attempt that resumes it stops", async () => {
    const chatId = `laneA-restore-chat-${randomUUID()}`;
    const jobId = `laneA-restore-${randomUUID()}`;

    const outcome = restoreVideoJob({
      id: jobId,
      ownerId: "laneA-user",
      status: "pending",
      request: { prompt: "a clip", },
      chatId,
      providers: [],
      deadline: Date.now() + 60_000,
      createdAt: 1,
      deferred: true,
      scheduledFor: 1,
    }, { config, database: fixture.db, },);

    expect(outcome,).toBe("resumed",);

    const attemptId = randomUUID();
    activate(attemptId, chatId,);
    engineHandler = async () => {
      cancelGeneration({
        attemptId,
        reason: CancelReason.UserCancel,
        source: CancelSource.User,
        detail: "stop",
      },);

      return OK_OUTCOME();
    };

    await pumpDueVideoJobs(Date.now(),);
    await renderSettled.promise;
    await drainMicrotasks(() => getVideoJob(jobId,)?.status !== "pending");

    expect(getVideoJob(jobId,)?.status,).toBe("failed",);
    expect(getVideoJob(jobId,)?.errorStatus,).toBe(499,);
    expect(persistCalls,).toBe(0,);
  });
},);
