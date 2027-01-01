// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for handleVideoGeneration (generation/video-gen-route.ts):
 * the auth + validation matrix (401 / 400 / 404 / 403 / 501) plus the
 * template-render, quota, engine-mapping, and persistence branches.
 * Engine internals (timeout mapping, BYO keys) live in video-engine.test.ts.
 *
 * Resource contract (parallel-safe): one :memory: SQLite per FILE (never a
 * shared db file), torn down in afterAll; fixed row ids (video-route-user,
 * route-chat-1, route-msg-1) are file-local; no ports, no sleeps. Module
 * mocks (config load, engine, quota, persist) follow the image-route
 * convention: registered up front under the ISOLATED guard, file runs under
 * --isolate in the gate.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { existsSync, } from "node:fs";
import { mkdir, mkdtemp, rm, } from "node:fs/promises";
import { join, } from "node:path";
import * as realDelete from "../assets/service/delete";
import * as realPersist from "../assets/service/persist-generated";
import * as realConfigLoad from "../config/load";
import { createConfigSchema, } from "../config/schema-class";
import { CancelReason, CancelSource, GenerationStatus, StorageBudgetScope, } from "../db/enums";
import type { DB, } from "../db/schema";
import { StorageWriteRefusedError, } from "../federation/storage-quota";
import * as realQuota from "../federation/storage-quota";
import { ErrorCode, } from "../routes/http-utils/status";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { insertActors, insertChats, insertMessages, insertUsers, } from "../test-utils/insert-helpers";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";
import { cancelGeneration, } from "./cancellation-actions/cancel";
import { activeGenerations, chatToAttempt, } from "./cancellation-tracker";
import type { ActiveGeneration, } from "./cancellation-tracker/types";
import { handleJobCancel, } from "./job-control";
import * as realVideoEngine from "./video-engine";
import type * as videoGenRoute from "./video-gen-route";
import { __resetVideoJobsForTests, getVideoJob, storeVideoJob, type VideoJob, } from "./video-jobs";

/** Engine outcome the route test controls per case. */
let engineOutcome: { ok: true } | { ok: false; error: string; status: number } = { ok: true, };
/** Engine submissions observed by the stub; snapshot per test. */
let engineCalls = 0;
/** Invoked inside the engine stub to cancel the chat mid-render. */
let engineCancel: (() => void) | null = null;
/**
 * Invoked inside the persist stub to cancel the chat mid-persist: the render
 * settled, but the discard lands while the asset write is in flight.
 */
let persistCancel: (() => void) | null = null;
/** Asset ids the delete stub removed (post-persist discard cleanup). */
const deletedAssetIds: string[] = [];
/** Asset id the persist stub writes for the job-control cancel regression. */
let orphanAssetId: string | null = null;
/** Upload dir override used by that regression (a real file is written there). */
let videoUploadDir = join(".tmp", "video-route-upload",);
/** Quota refusal to throw, or null for the pass-through path. */
let quotaRefusal: StorageWriteRefusedError | null = null;
/** Persisted asset the stub returns; null simulates a persistence miss. */
let persistAsset: { id: string; filename: string; mime_type: string } | null = {
  id: "video-asset-1",
  filename: "clip.mp4",
  mime_type: "video/mp4",
};

/** Video provider list the config stub serves; null = unconfigured (501). */
let videoProviders: Array<Record<string, unknown>> | null = [
  {
    name: "video-test-provider",
    baseUrl: "http://127.0.0.1:8188",
    apiFamily: "comfyui",
    workflow: "txt2video",
    timeout: 1_000,
    generationTimeout: 5_000,
  },
];

/** Selection the mocked resolver returns; undefined = no stored selection. */
let resolvedWorkflowForTests: string | undefined;
/** Resolver calls, for precedence assertions. */
const workflowResolverCalls: Array<Record<string, unknown>> = [];
/** Provider snapshots handed to the engine, captured at dispatch time. */
const videoEngineCalls: Array<Array<Record<string, unknown>>> = [];

/** Request snapshots handed to the engine, captured at dispatch time. */
const videoEngineRequests: Array<Record<string, unknown>> = [];

// ── Register mocks BEFORE importing the module under test ──────────────────────
//
// Bun's mock.module is process-global for a whole `bun test` invocation and
// cannot be unmocked: without isolation these stubs leak into every later
// test file (an unguarded config stub made the sibling template-route suite
// see a configured video provider, so its "no provider -> 501" case saw the
// async 202 submit instead). The repo convention for such files is
// `describeOrSkip` + an ISOLATED guard: plain `bun test src/` skips
// registration entirely, and the canonical gate (`bun run check` / `test:unit`)
// runs with `--isolate`, where each file gets its own module registry and the
// mocks cannot leak.
if (ISOLATED) {
  mock.module("../config/load", () => ({
    ...realConfigLoad,
    loadConfig: () => ({
      ...structuredClone(createConfigSchema().defaults,),
      assets: { uploadDir: videoUploadDir, },
      generation: { providers: { video: videoProviders, }, },
    }),
  }),);

  mock.module("./video-engine", () => ({
    ...realVideoEngine,
    generateVideoWithFailover: async (providers: Array<Record<string, unknown>>, request: Record<string, unknown>,) => {
      videoEngineCalls.push(providers.map((provider,) => ({ ...provider, })),);

      videoEngineRequests.push({ ...request, },);
      engineCancel?.();
      engineCalls += 1;
      if (!engineOutcome.ok) { return engineOutcome; }

      return {
        ok: true,
        buffer: Buffer.from("fake-video-bytes",),
        mimeType: "video/mp4",
        providerId: "comfyui:txt2video",
      };
    },
  }),);

  mock.module("../federation/storage-quota", () => ({
    ...realQuota,
    assertGenerationFitsStorage: async () => {
      if (quotaRefusal) { throw quotaRefusal; }
    },
  }),);

  mock.module("../assets/service/persist-generated", () => ({
    ...realPersist,
    persistGeneratedImages: async (opts: {
      database: Kysely<DB>;
      ownerId: string;
      uploadDir: string;
      links: Array<{ entityType: string; entityId: string; label: string }>;
      assetType?: string;
    },) => {
      persistCancel?.();
      lastPersistOpts = { links: opts.links, assetType: opts.assetType, };
      if (orphanAssetId) {
        const storagePath = `${orphanAssetId}.mp4`;
        await opts.database.insertInto("assets",).values({
          id: orphanAssetId,
          owner_id: opts.ownerId,
          filename: storagePath,
          mime_type: "video/mp4",
          asset_type: "video",
          size_bytes: 7,
          storage_path: storagePath,
        },).execute();

        await Bun.write(join(opts.uploadDir, storagePath,), "clip",);
        return [{ asset: { id: orphanAssetId, filename: storagePath, mime_type: "video/mp4", }, duplicate: false, },];
      }

      return persistAsset ? [{ asset: persistAsset, duplicate: false, },] : [];
    },
  }),);

  mock.module("../assets/service/delete", () => ({
    ...realDelete,
    deleteAsset: async (opts: { assetId: string; database: Kysely<DB>; uploadDir: string },) => {
      // Mirror the production delete effect (row + file); the real service is
      // mocked process-wide, so it cannot be called from this stub.
      if (opts.assetId === orphanAssetId) {
        await opts.database.deleteFrom("assets",).where("id", "=", opts.assetId,).execute();
        await rm(join(opts.uploadDir, `${opts.assetId}.mp4`,), { force: true, },);
      }

      deletedAssetIds.push(opts.assetId,);
      return true;
    },
  }),);
}

/** Last opts the persist stub received; null when the render never persisted. */
let lastPersistOpts: {
  links: Array<{ entityType: string; entityId: string; label: string }>;
  assetType?: string;
} | null = null;

// Dynamic import: mocks must register before the SUT module evaluates.
let handleVideoGeneration: typeof videoGenRoute.handleVideoGeneration;
let handleVideoGenerationStatus: typeof videoGenRoute.handleVideoGenerationStatus;
let startVideoRender: typeof videoGenRoute.startVideoRender;

if (ISOLATED) {
  mock.module("./workflow-selection", () => ({
    getWorkflowDefaults: () => ({
      "image.generate": { supported: [], default: "", },
      "image.edit": { supported: [], default: "", },
      "video.generate": { supported: ["explicit-video-wf", "txt2video",], default: "txt2video", },
      "audio.generate": { supported: [], default: "", },
    }),
    resolveWorkflowForUseCase: async (opts: Record<string, unknown>,) => {
      workflowResolverCalls.push(opts,);
      return resolvedWorkflowForTests;
    },
  }),);

  ({ handleVideoGeneration, handleVideoGenerationStatus, startVideoRender, } = await import("./video-gen-route"));
}

/**
 * Submit a clip and poll to a terminal state (bounded: ~50 x 10ms ticks).
 * @param body - the submit body
 * @param db - the test database
 * @param userId - the submitting user
 * @returns the terminal poll payload
 */
async function submitAndPoll(body: unknown, db: Kysely<DB>, userId: string,): Promise<{
  submitStatus: number;
  jobId: string;
  terminal: Record<string, unknown>;
}> {
  const submit = await handleVideoGeneration(body, db, userId, "user",);
  const submitBody = (await submit.json()) as { data: { jobId: string; status: string } };
  return {
    submitStatus: submit.status,
    jobId: submitBody.data.jobId,
    terminal: await pollToTerminal(submitBody.data.jobId, db, userId,),
  };
}

async function pollToTerminal(jobId: string, db: Kysely<DB>, userId: string,): Promise<Record<string, unknown>> {
  let terminal: Record<string, unknown> = {};
  for (let tick = 0; tick < 50; tick += 1) {
    const poll = await handleVideoGenerationStatus(jobId, db, userId, "user",);
    const payload = (await poll.json()) as { data: Record<string, unknown> };
    terminal = payload.data;
    if (terminal["status"] !== "pending") { break; }
    await new Promise((resolve,) => setTimeout(resolve, 10,));
  }

  return terminal;
}

describeOrSkip("handleVideoGeneration — pre-engine gates", () => {
  let testDb: TestDb;
  let db: Kysely<DB>;

  beforeAll(async () => {
    testDb = await createTestDb();
    db = testDb.db;
    await insertUsers(db, "video-route-user", "Video Route User", { id: "video-route-user", } as never,);
    engineOutcome = { ok: true, };
    quotaRefusal = null;
    persistAsset = { id: "video-asset-1", filename: "clip.mp4", mime_type: "video/mp4", };
  },);

  afterAll(() => destroyTestDb(testDb,));

  test("401 without an authenticated user", async () => {
    const res = await handleVideoGeneration({ prompt: "x", }, db,);
    expect(res.status,).toBe(401,);
  });

  test("400 when the prompt is missing or empty", async () => {
    for (const prompt of [undefined, "",]) {
      const res = await handleVideoGeneration({ prompt, }, db, "video-route-user", "user",);
      expect(res.status,).toBe(400,);
    }
  });

  test("400s a prompt of 2001 characters with the bound message", async () => {
    const res = await handleVideoGeneration(
      { prompt: "x".repeat(2_001,), },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(400,);
    const body = (await res.json()) as { error: string };
    expect(body.error,).toBe("prompt must be 1..2000 characters",);
  });

  test("passes a 2000-character prompt past the bound", async () => {
    const configured = videoProviders;
    videoProviders = null;
    try {
      const res = await handleVideoGeneration(
        { prompt: "x".repeat(2_000,), },
        db,
        "video-route-user",
        "user",
      );

      // The no-provider gate sits after the prompt bound: reaching it proves
      // the 2000-character body was accepted by the bound check.
      expect(res.status,).toBe(501,);
      const body = (await res.json()) as { error: string };
      expect(body.error,).toContain("No video generation provider configured",);
    } finally {
      videoProviders = configured;
    }
  });

  test("501 when no video provider is configured", async () => {
    videoProviders = null;
    const res = await handleVideoGeneration({ prompt: "a clip", }, db, "video-route-user", "user",);
    expect(res.status,).toBe(501,);
    const body = (await res.json()) as { error: string };
    expect(body.error,).toContain("No video generation provider configured",);
    videoProviders = [
      {
        name: "video-test-provider",
        baseUrl: "http://127.0.0.1:8188",
        apiFamily: "comfyui",
        workflow: "txt2video",
        timeout: 1_000,
        generationTimeout: 5_000,
      },
    ];
  });

  test("403 when the linked chat is unknown to this user (IDOR write guard)", async () => {
    const res = await handleVideoGeneration(
      { prompt: "a clip", chatId: "no-such-chat", },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(403,);
  });

  test("global hold never masks chat refusals and refuses an authorized start", async () => {
    const { setConfig, } = await import("../admin/config");
    const { GENERATION_PAUSED_KEY, } = await import("./global-hold");
    await setConfig(db, GENERATION_PAUSED_KEY, "true", "test pause",);
    try {
      const foreign = await handleVideoGeneration(
        { prompt: "a clip", chatId: "no-such-chat", },
        db,
        "video-route-user",
        "user",
      );

      expect(foreign.status,).toBe(403,);

      const missingMessage = await handleVideoGeneration(
        { prompt: "a clip", messageId: "no-such-message", },
        db,
        "video-route-user",
        "user",
      );

      expect(missingMessage.status,).toBe(404,);

      const held = await handleVideoGeneration({ prompt: "a clip", }, db, "video-route-user", "user",);
      expect(held.status,).toBe(409,);
      const body = (await held.json()) as { error: string };
      expect(body.error,).toBe("Generation is paused by the operator - try again later",);
    } finally {
      await setConfig(db, GENERATION_PAUSED_KEY, "false", "test resume",);
    }
  });

  test("409s a paused chat after auth and before quota, provider or persist work", async () => {
    await insertChats(db, "Paused video chat", "video-route-user", {
      id: "route-chat-paused",
      story_state: JSON.stringify({ isPaused: true, },),
    } as never,);

    quotaRefusal = new StorageWriteRefusedError("storage quota exceeded", {
      errorCode: ErrorCode.QuotaExceeded,
      scope: StorageBudgetScope.Total,
      limitBytes: 1,
      wouldUseBytes: 2,
    },);

    const engineBefore = engineCalls;
    const persistBefore = lastPersistOpts;
    try {
      const paused = await handleVideoGeneration(
        { prompt: "a clip", chatId: "route-chat-paused", },
        db,
        "video-route-user",
        "user",
      );

      expect(paused.status,).toBe(409,);
      expect((await paused.json() as { error: string }).error,).toBe("Chat is paused - resume to generate",);
      expect(engineCalls,).toBe(engineBefore,);
      expect(lastPersistOpts,).toBe(persistBefore,);

      const foreign = await handleVideoGeneration(
        { prompt: "a clip", chatId: "route-chat-paused", },
        db,
        "video-route-stranger",
        "user",
      );

      expect(foreign.status,).toBe(403,);
      expect(engineCalls,).toBe(engineBefore,);

      quotaRefusal = null;
      await db.updateTable("chats",).set({ story_state: "{}", },).where("id", "=", "route-chat-paused",)
        .execute();

      const unpaused = await handleVideoGeneration(
        { prompt: "", chatId: "route-chat-paused", },
        db,
        "video-route-user",
        "user",
      );

      expect(unpaused.status,).toBe(400,);
    } finally {
      quotaRefusal = null;
      await db.deleteFrom("chats",).where("id", "=", "route-chat-paused",).execute();
    }
  });

  test("404 when the linked message does not exist", async () => {
    const res = await handleVideoGeneration(
      { prompt: "a clip", messageId: "no-such-message", },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(404,);
  });

  test("400 when the messageId belongs to a different chat than chatId", async () => {
    await insertChats(db, "Route chat", "video-route-user", { id: "route-chat-1", } as never,);
    await insertActors(db, "Route Actor", { id: "route-actor-1", },);
    await insertMessages(db, "route-chat-1", "route-actor-1", "user", "hello", { id: "route-msg-1", },);

    const res = await handleVideoGeneration(
      { prompt: "a clip", messageId: "route-msg-1", chatId: "route-chat-other", },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(400,);
  });

  test("202 submit + poll-to-done persists the clip and links chat + message", async () => {
    engineOutcome = { ok: true, };
    quotaRefusal = null;
    persistAsset = { id: "video-asset-1", filename: "clip.mp4", mime_type: "video/mp4", };
    await insertChats(db, "Clip chat", "video-route-user", { id: "route-chat-clip", } as never,);
    await insertMessages(db, "route-chat-clip", "route-actor-1", "user", "clip msg", { id: "route-msg-clip", },);

    // Async submit flow: 202 with a job id, then poll to done with the
    // same asset shape the old inline 200 returned (persistence + links
    // happen in the background continuation).
    const { submitStatus, terminal, } = await submitAndPoll(
      { prompt: "a dragon flies", chatId: "route-chat-clip", messageId: "route-msg-clip", },
      db,
      "video-route-user",
    );

    expect(submitStatus,).toBe(202,);
    expect(terminal["status"],).toBe("done",);
    const asset = terminal["asset"] as { id: string; provider: string };
    expect(asset.id,).toBe("video-asset-1",);
    expect(asset.provider,).toBe("comfyui:txt2video",);
    // The persist stub records its opts: AC3 pins assetType + both links.
    expect(lastPersistOpts?.assetType,).toBe("video",);
    expect(lastPersistOpts?.links,).toEqual([
      { entityType: "message", entityId: "route-msg-clip", label: "generated", },
      { entityType: "chat", entityId: "route-chat-clip", label: "generated", },
    ],);
  });

  test("404 when templateId names no owned template", async () => {
    const res = await handleVideoGeneration(
      { templateId: "no-such-template", },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(404,);
  });

  test("400 when the owned template is not a video template", async () => {
    await db.insertInto("prompt_templates",).values({
      id: "image-template-1",
      owner_id: "video-route-user",
      name: "Image template",
      modality: "image",
      payload: JSON.stringify({ templateBody: "an image", },),
    } as never,).execute();

    const res = await handleVideoGeneration(
      { templateId: "image-template-1", },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(400,);
  });

  test("400 when the video template payload is malformed", async () => {
    await db.insertInto("prompt_templates",).values({
      id: "broken-video-template",
      owner_id: "video-route-user",
      name: "Broken video",
      modality: "video",
      payload: "not-json",
    } as never,).execute();

    const res = await handleVideoGeneration(
      { templateId: "broken-video-template", },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(400,);
  });

  test("200 when a video template renders the prompt", async () => {
    engineOutcome = { ok: true, };
    quotaRefusal = null;
    persistAsset = { id: "video-asset-tpl", filename: "tpl.mp4", mime_type: "video/mp4", };
    await db.insertInto("prompt_templates",).values({
      id: "video-template-1",
      owner_id: "video-route-user",
      name: "Spell clip",
      modality: "video",
      payload: JSON.stringify({ body: "{{subject}} casts a spell", },),
    } as never,).execute();

    const { submitStatus, terminal, } = await submitAndPoll(
      { templateId: "video-template-1", context: { subject: "Mira", }, },
      db,
      "video-route-user",
    );

    expect(submitStatus,).toBe(202,);
    expect(terminal["status"],).toBe("done",);
    expect((terminal["asset"] as { id: string }).id,).toBe("video-asset-tpl",);
    persistAsset = { id: "video-asset-1", filename: "clip.mp4", mime_type: "video/mp4", };
  });

  test("429 when the storage quota refuses the render", async () => {
    quotaRefusal = new StorageWriteRefusedError("storage quota exceeded", {
      errorCode: ErrorCode.QuotaExceeded,
      scope: StorageBudgetScope.Total,
      limitBytes: 1,
      wouldUseBytes: 2,
    },);

    const res = await handleVideoGeneration(
      { prompt: "a clip", },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(429,);
    quotaRefusal = null;
  });

  test("507 when the asset root is unreachable", async () => {
    quotaRefusal = new StorageWriteRefusedError("storage is unavailable", {
      errorCode: ErrorCode.StorageUnavailable,
      scope: StorageBudgetScope.Total,
      limitBytes: null,
      wouldUseBytes: 1,
    },);

    const res = await handleVideoGeneration(
      { prompt: "a clip", },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(507,);
    quotaRefusal = null;
  });

  test("engine failure surfaces on poll as failed with its status", async () => {
    engineOutcome = { ok: false, error: "Video generation timed out after 5000ms", status: 504, };
    quotaRefusal = null;

    const { submitStatus, terminal, } = await submitAndPoll({ prompt: "a clip", }, db, "video-route-user",);

    expect(submitStatus,).toBe(202,);
    expect(terminal["status"],).toBe("failed",);
    expect(terminal["code"],).toBe(504,);
    expect(terminal["error"],).toContain("timed out",);
    engineOutcome = { ok: true, };
  });

  test("500 when persistence yields no asset", async () => {
    engineOutcome = { ok: true, };
    quotaRefusal = null;
    persistAsset = null;

    const { submitStatus, terminal, } = await submitAndPoll({ prompt: "a clip", }, db, "video-route-user",);

    expect(submitStatus,).toBe(202,);
    expect(terminal["status"],).toBe("failed",);
    expect(terminal["code"],).toBe(500,);
    persistAsset = { id: "video-asset-1", filename: "clip.mp4", mime_type: "video/mp4", };
  });

  test("non-object body returns 400 instead of throwing", async () => {
    for (const body of [null, "clip", 42, ["clip",],]) {
      const res = await handleVideoGeneration(body, db, "video-route-user", "user",);
      expect(res.status,).toBe(400,);
    }
  });

  test("inline workflow graph returns 400 without submitting to the engine", async () => {
    const before = engineCalls;
    const res = await handleVideoGeneration(
      { prompt: "a clip", workflow: {}, },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(400,);
    expect(engineCalls,).toBe(before,);
    expect(await res.json(),).toMatchObject({ error: expect.stringContaining("workflow must be",), },);
  });

  test("a structurally valid inline graph is still rejected at the boundary", async () => {
    const before = engineCalls;
    const res = await handleVideoGeneration(
      {
        prompt: "a clip",
        workflow: {
          "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "model.safetensors", }, },
          "2": { class_type: "SaveVideo", inputs: { images: ["1", 0,], }, },
        },
      },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(400,);
    expect(engineCalls,).toBe(before,);
  });

  test("invalid LoRA config returns 400 without submitting to the engine", async () => {
    const before = engineCalls;
    const res = await handleVideoGeneration(
      { prompt: "a clip", lora: { name: "", strength: 0.5, backend: "comfyui", }, },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(400,);
    expect(engineCalls,).toBe(before,);
  });

  test("valid LoRA config is refused before the engine", async () => {
    const before = engineCalls;
    const res = await handleVideoGeneration(
      {
        prompt: "a clip",
        workflow: "txt2video",
        lora: { name: "detail_lora", strength: 0.5, backend: "comfyui", },
      },
      db,
      "video-route-user",
      "user",
    );

    expect(res.status,).toBe(400,);
    expect(engineCalls,).toBe(before,);
  });

  beforeEach(() => {
    __resetVideoJobsForTests();
    engineOutcome = { ok: true, };
    quotaRefusal = null;
    persistAsset = { id: "video-asset-1", filename: "clip.mp4", mime_type: "video/mp4", };
    lastPersistOpts = null;
    persistCancel = null;
    deletedAssetIds.length = 0;
  },);
},);

describeOrSkip("handleVideoGenerationStatus — async poll", () => {
  let statusDb: TestDb;
  let pollDb: Kysely<DB>;

  beforeAll(async () => {
    statusDb = await createTestDb();
    pollDb = statusDb.db;
    await insertUsers(pollDb, "video-status-user", "Video Status User", { id: "video-status-user", },);
    await insertUsers(pollDb, "video-status-other", "Video Status Other", { id: "video-status-other", },);
  },);

  afterAll(() => destroyTestDb(statusDb,));

  beforeEach(() => {
    __resetVideoJobsForTests();
    engineOutcome = { ok: true, };
    quotaRefusal = null;
    persistAsset = { id: "video-asset-1", filename: "clip.mp4", mime_type: "video/mp4", };
    lastPersistOpts = null;
    persistCancel = null;
    deletedAssetIds.length = 0;
  },);

  test("submit returns 202 + jobId immediately, poll reaches done", async () => {
    // Immediacy: the submit response returns while the render is still
    // in flight — the first poll must observe pending, not a settled job.
    const submit = await handleVideoGeneration({ prompt: "a clip", }, pollDb, "video-status-user", "user",);
    expect(submit.status,).toBe(202,);
    const submitBody = (await submit.json()) as { data: { jobId: string; status: string } };
    expect(submitBody.data.status,).toBe("pending",);
    expect(typeof submitBody.data.jobId,).toBe("string",);

    const { terminal, } = await submitAndPoll({ prompt: "a clip", }, pollDb, "video-status-user",);
    expect(terminal["status"],).toBe("done",);
  });

  test("400s an out-of-window scheduledFor before storing a job", async () => {
    const res = await handleVideoGeneration(
      { prompt: "bad schedule", scheduledFor: "tomorrow", },
      pollDb,
      "video-status-user",
      "user",
    );

    expect(res.status,).toBe(400,);
  });

  test("deferred submit stores the job without dispatching the engine", async () => {
    const res = await handleVideoGeneration(
      { prompt: "later clip", scheduledFor: Date.now() + 60_000, },
      pollDb,
      "video-status-user",
      "user",
    );

    expect(res.status,).toBe(202,);
    const submitBody = (await res.json()) as { data: { jobId: string } };

    expect(getVideoJob(submitBody.data.jobId,)?.deferred,).toBe(true,);
  });

  test("done poll returns id/url/filename/mimeType/provider", async () => {
    const { terminal, } = await submitAndPoll({ prompt: "a clip", }, pollDb, "video-status-user",);
    expect(terminal["status"],).toBe("done",);
    const asset = terminal["asset"] as Record<string, unknown>;
    expect(asset["id"],).toBe("video-asset-1",);
    expect(asset["url"],).toBe("/api/v1/assets/video-asset-1/raw",);
    expect(asset["filename"],).toBe("clip.mp4",);
    expect(asset["mimeType"],).toBe("video/mp4",);
    expect(asset["provider"],).toBe("comfyui:txt2video",);
  });

  test("401 without an authenticated user", async () => {
    const res = await handleVideoGenerationStatus("any-job", pollDb,);
    expect(res.status,).toBe(401,);
  });

  test("404 for an unknown job id", async () => {
    const res = await handleVideoGenerationStatus("no-such-job", pollDb, "video-status-user", "user",);
    expect(res.status,).toBe(404,);
  });

  test("404 for another user's job (oracle rule)", async () => {
    const submit = await handleVideoGeneration({ prompt: "a clip", }, pollDb, "video-status-user", "user",);
    const submitBody = (await submit.json()) as { data: { jobId: string } };

    const res = await handleVideoGenerationStatus(submitBody.data.jobId, pollDb, "video-status-other", "user",);
    expect(res.status,).toBe(404,);
  });

  test("expired pending job polls failed with timeout code 504", async () => {
    // Deterministic: inject an aged pending job via the store seam — no
    // race with the background continuation, no tiny-timeout flakiness.
    storeVideoJob({
      id: "aged-video-job",
      ownerId: "video-status-user",
      status: "pending",
      request: { prompt: "a clip", },
      providers: [],
      deadline: Date.now() - 1,
      createdAt: Date.now() - 10_000,
    },);

    const res = await handleVideoGenerationStatus("aged-video-job", pollDb, "video-status-user", "user",);
    const body = (await res.json()) as { data: { status: string; code: number; error: string } };
    expect(body.data.status,).toBe("failed",);
    expect(body.data.code,).toBe(504,);
    expect(body.data.error,).toContain("timed out",);
  });

  test("engine failure polls failed with the engine code", async () => {
    engineOutcome = { ok: false, error: "boom", status: 502, };
    const { submitStatus, terminal, } = await submitAndPoll(
      { prompt: "a clip", },
      pollDb,
      "video-status-user",
    );

    expect(submitStatus,).toBe(202,);
    expect(terminal["status"],).toBe("failed",);
    expect(terminal["code"],).toBe(502,);
    expect(terminal["error"],).toBe("boom",);
  });

  test("cancel mid-render fails the job with 499 and persists no clip", async () => {
    await insertUsers(pollDb, "video-discard-user", "Discard User", { id: "video-discard-user", } as never,);
    await insertChats(pollDb, "Discard Chat", "video-discard-user", { id: "discard-chat", } as never,);
    const attemptId = randomUUID();
    const previousGen = activeGenerations.get(attemptId,);
    const previousChat = chatToAttempt.get("discard-chat",);
    // Only the fields cancelGeneration touches are needed; the cast keeps this
    // route test independent of the full ActiveGeneration fixture.
    const active = {
      attemptId,
      chatId: "discard-chat",
      status: GenerationStatus.Streaming,
      abortController: new AbortController(),
      repetitionDetector: { getBufferText: () => "", },
      sideEffectJobs: undefined,
      events: undefined,
    } as unknown as ActiveGeneration;

    try {
      activeGenerations.set(attemptId, active,);
      chatToAttempt.set("discard-chat", attemptId,);
      engineCancel = () => {
        cancelGeneration({
          attemptId,
          reason: CancelReason.UserCancel,
          source: CancelSource.User,
          detail: "stop",
        },);
      };

      const { submitStatus, terminal, } = await submitAndPoll(
        { prompt: "a cancelled clip", chatId: "discard-chat", },
        pollDb,
        "video-discard-user",
      );

      expect(submitStatus,).toBe(202,);
      expect(terminal["status"],).toBe("failed",);
      expect(terminal["code"],).toBe(499,);
      expect(lastPersistOpts,).toBeNull();
    } finally {
      engineCancel = null;
      if (previousGen === undefined) { activeGenerations.delete(attemptId,); }
      else { activeGenerations.set(attemptId, previousGen,); }

      if (previousChat === undefined) { chatToAttempt.delete("discard-chat",); }
      else { chatToAttempt.set("discard-chat", previousChat,); }
    }
  });

  test("cancel during persist deletes the orphaned asset and fails the job with 499", async () => {
    await insertUsers(
      pollDb,
      "video-persist-cancel-user",
      "Persist Cancel User",
      { id: "video-persist-cancel-user", } as never,
    );

    await insertChats(
      pollDb,
      "Persist Cancel Chat",
      "video-persist-cancel-user",
      { id: "persist-cancel-chat", } as never,
    );

    const attemptId = randomUUID();
    const previousGen = activeGenerations.get(attemptId,);
    const previousChat = chatToAttempt.get("persist-cancel-chat",);
    const active = {
      attemptId,
      chatId: "persist-cancel-chat",
      status: GenerationStatus.Streaming,
      abortController: new AbortController(),
      repetitionDetector: { getBufferText: () => "", },
      sideEffectJobs: undefined,
      events: undefined,
    } as unknown as ActiveGeneration;

    try {
      activeGenerations.set(attemptId, active,);
      chatToAttempt.set("persist-cancel-chat", attemptId,);
      // The engine settles fine; the user cancels while the asset write
      // is in flight. The post-persist discard branch must remove the
      // just-written asset instead of leaving a cancelled clip behind.
      persistCancel = () => {
        cancelGeneration({
          attemptId,
          reason: CancelReason.UserCancel,
          source: CancelSource.User,
          detail: "stop",
        },);
      };

      const { submitStatus, terminal, } = await submitAndPoll(
        { prompt: "a doomed clip", chatId: "persist-cancel-chat", },
        pollDb,
        "video-persist-cancel-user",
      );

      expect(submitStatus,).toBe(202,);
      expect(terminal["status"],).toBe("failed",);
      expect(terminal["code"],).toBe(499,);
      // The render settled, so the write started before the cancel landed.
      expect(lastPersistOpts,).not.toBeNull();
      expect(deletedAssetIds,).toContain("video-asset-1",);
    } finally {
      persistCancel = null;
      if (previousGen === undefined) { activeGenerations.delete(attemptId,); }
      else { activeGenerations.set(attemptId, previousGen,); }

      if (previousChat === undefined) { chatToAttempt.delete("persist-cancel-chat",); }
      else { chatToAttempt.set("persist-cancel-chat", previousChat,); }
    }
  });

  test("job-control cancel during persist leaves no asset row or file", async () => {
    const userId = "video-job-control-user";
    await insertUsers(pollDb, userId, "Job Control User", { id: userId, } as never,);
    await mkdir(".tmp", { recursive: true, },);
    const uploadDir = await mkdtemp(join(".tmp", "video-cancel-discard-",),);
    const assetId = randomUUID();
    orphanAssetId = assetId;
    videoUploadDir = uploadDir;
    let cancelResult: Promise<Response> | undefined;
    try {
      const submit = await handleVideoGeneration({ prompt: "a job-control cancelled clip", }, pollDb, userId, "user",);
      expect(submit.status,).toBe(202,);
      const submitBody = (await submit.json()) as { data: { jobId: string; status: string } };
      expect(submitBody.data.status,).toBe("pending",);
      // Cancel through the control endpoint, not the chat discard handle:
      // the shipped orphan fix only reads the latter.
      persistCancel = () => {
        cancelResult = handleJobCancel(submitBody.data.jobId, userId,);
      };

      const terminal = await pollToTerminal(submitBody.data.jobId, pollDb, userId,);
      expect(terminal["status"],).toBe("failed",);
      expect(terminal["code"],).toBe(499,);
      await cancelResult;
      // The poll sees the cancelled job before the render cleanup await
      // finishes; wait for the delete stub to record its completed delete.
      for (let tick = 0; tick < 50 && !deletedAssetIds.includes(assetId,); tick += 1) {
        await new Promise((resolve,) => setTimeout(resolve, 10,));
      }

      expect(lastPersistOpts,).not.toBeNull();
      expect(deletedAssetIds,).toContain(assetId,);
      expect(
        await pollDb.selectFrom("assets",).select("id",).where("id", "=", assetId,).executeTakeFirst(),
      ).toBeUndefined();

      expect(existsSync(join(uploadDir, `${assetId}.mp4`,),),).toBe(false,);
    } finally {
      persistCancel = null;
      orphanAssetId = null;
      videoUploadDir = join(".tmp", "video-route-upload",);
      await rm(uploadDir, { recursive: true, force: true, },);
    }
  });

  test("202 does not wait for the render: submit returns while the job is pending", async () => {
    engineOutcome = { ok: true, };
    const submit = await handleVideoGeneration({ prompt: "a slow clip", }, pollDb, "video-status-user", "user",);
    expect(submit.status,).toBe(202,);
    const submitBody = (await submit.json()) as { data: { jobId: string; status: string } };
    // The gate queues; it never blocks the HTTP request. The continuation
    // settles in the background — poll it to done like any other submit.
    expect(submitBody.data.status,).toBe("pending",);

    const { terminal, } = await submitAndPoll({ prompt: "a slow clip", }, pollDb, "video-status-user",);

    expect(terminal["status"],).toBe("done",);
  });

  test("local-box providers serialize at the route: second submit queues behind the first", async () => {
    // Same box key on the stubbed providers: the continuation routes both
    // renders through one FIFO tail, so the second stays pending until the
    // first settles — then both reach done with an unchanged poll shape.
    videoProviders = [
      {
        name: "video-local-test",
        baseUrl: "http://127.0.0.1:8188",
        apiFamily: "comfyui",
        workflow: "txt2video",
        timeout: 1_000,
        generationTimeout: 5_000,
        localBox: "route-test-box",
      },
    ];

    engineOutcome = { ok: true, };

    const first = await handleVideoGeneration({ prompt: "first", }, pollDb, "video-status-user", "user",);
    expect(first.status,).toBe(202,);
    const second = await handleVideoGeneration({ prompt: "second", }, pollDb, "video-status-user", "user",);
    expect(second.status,).toBe(202,);

    const firstBody = (await first.json()) as { data: { jobId: string } };
    const secondBody = (await second.json()) as { data: { jobId: string } };
    expect(firstBody.data.jobId,).not.toBe(secondBody.data.jobId,);

    const { terminal: firstTerminal, } = await submitAndPoll(
      { prompt: "first", },
      pollDb,
      "video-status-user",
    );

    const { terminal: secondTerminal, } = await submitAndPoll(
      { prompt: "second", },
      pollDb,
      "video-status-user",
    );

    expect(firstTerminal["status"],).toBe("done",);
    expect(secondTerminal["status"],).toBe("done",);

    videoProviders = [
      {
        name: "video-test-provider",
        baseUrl: "http://127.0.0.1:8188",
        apiFamily: "comfyui",
        workflow: "txt2video",
        timeout: 1_000,
        generationTimeout: 5_000,
      },
    ];
  });
},);

// ── Stored workflow selection (useCase: video.generate) ─────────────────────────

describeOrSkip("handleVideoGeneration — workflow selection", () => {
  let selectionDb: TestDb;
  let selectionDbHandle: Kysely<DB>;
  const configuredProviders = () => [
    {
      name: "video-test-provider",
      baseUrl: "http://127.0.0.1:8188",
      apiFamily: "comfyui",
      workflow: "txt2video",
      timeout: 1_000,
      generationTimeout: 5_000,
    },
  ];

  beforeAll(async () => {
    selectionDb = await createTestDb();
    selectionDbHandle = selectionDb.db;
    // The handler's NSFW base gate denies unknown users; seed the workflow
    // selection user as an age-gate-passing adult.
    await insertUsers(selectionDbHandle, "video-route-user", "Video Route User", {
      id: "video-route-user" as never,
      birth_date: "1990-01-01",
      age_gate_accepted_at: "2026-01-01T00:00:00Z",
    },);
  },);

  afterAll(() => destroyTestDb(selectionDb,));

  beforeEach(() => {
    engineOutcome = { ok: true, };
    quotaRefusal = null;
    videoProviders = configuredProviders();
    resolvedWorkflowForTests = undefined;
    workflowResolverCalls.length = 0;
    videoEngineCalls.length = 0;

    videoEngineRequests.length = 0;
  },);

  afterEach(() => {
    resolvedWorkflowForTests = undefined;
    videoProviders = configuredProviders();
  },);

  test("stored selection reaches the engine without mutating config", async () => {
    resolvedWorkflowForTests = "stored-video-wf";

    const { terminal, } = await submitAndPoll({ prompt: "a clip", }, selectionDbHandle, "video-route-user",);

    expect(terminal["status"],).toBe("done",);
    expect(workflowResolverCalls,).toHaveLength(1,);
    expect(workflowResolverCalls[0],).toMatchObject({
      userId: "video-route-user",
      useCase: "video.generate",
      fallback: "txt2video",
    },);

    expect(videoEngineCalls[0]?.[0]?.workflow,).toBe("stored-video-wf",);
    expect(videoProviders?.[0]?.workflow,).toBe("txt2video",);
  });

  test("explicit body workflow wins and skips the resolver", async () => {
    resolvedWorkflowForTests = "stored-video-wf";

    const { terminal, } = await submitAndPoll(
      { prompt: "a clip", workflow: "explicit-video-wf", },
      selectionDbHandle,
      "video-route-user",
    );

    expect(terminal["status"],).toBe("done",);
    expect(workflowResolverCalls,).toHaveLength(0,);
    expect(videoEngineCalls[0]?.[0]?.workflow,).toBe("explicit-video-wf",);
    expect(videoProviders?.[0]?.workflow,).toBe("txt2video",);
  });

  test("sampling pins reach the engine request", async () => {
    const { terminal, } = await submitAndPoll(
      {
        prompt: "a clip",
        steps: 31,
        cfgScale: 6.5,
        sampler_name: "euler_a",
        scheduler: "karras",
      },
      selectionDbHandle,
      "video-route-user",
    );

    expect(terminal["status"],).toBe("done",);
    expect(videoEngineRequests[0],).toMatchObject({
      steps: 31,
      cfgScale: 6.5,
      sampler: "euler_a",
      scheduler: "karras",
    },);
  });

  test("overrides every configured provider on the per-request copy only", async () => {
    resolvedWorkflowForTests = "stored-video-wf";
    const storedVideoWf = "stored-video-wf";
    videoProviders = [
      {
        name: "first",
        baseUrl: "http://127.0.0.1:8188",
        apiFamily: "comfyui",
        workflow: "first-wf",
        generationTimeout: 5_000,
      },
      {
        name: "second",
        baseUrl: "http://127.0.0.1:8189",
        apiFamily: "comfyui",
        workflow: "second-wf",
        generationTimeout: 5_000,
      },
    ];

    const { terminal, } = await submitAndPoll({ prompt: "a clip", }, selectionDbHandle, "video-route-user",);

    expect(terminal["status"],).toBe("done",);
    expect(videoEngineCalls[0]?.map((provider,) => provider.workflow),).toEqual([
      storedVideoWf,
      storedVideoWf,
    ],);

    expect(videoProviders?.map((provider,) => provider.workflow),).toEqual(["first-wf", "second-wf",],);
  });

  test("falls back to the configured workflow when no selection resolves", async () => {
    const { terminal, } = await submitAndPoll({ prompt: "a clip", }, selectionDbHandle, "video-route-user",);

    expect(terminal["status"],).toBe("done",);
    expect(workflowResolverCalls,).toHaveLength(1,);
    expect(videoEngineCalls[0]?.[0]?.workflow,).toBe("txt2video",);
  });
},);

describeOrSkip("startVideoRender — deferred re-entry and dispatch gate", () => {
  let seamDb: TestDb;
  let seamHandle: Kysely<DB>;
  let deps: Parameters<typeof startVideoRender>[1];

  beforeAll(async () => {
    seamDb = await createTestDb();
    seamHandle = seamDb.db;
    deps = {
      generationTimeout: 5_000,
      resolveApiKey: async () => undefined,
      database: seamHandle,
      uploadDir: "/tmp",
      discard: { isDiscarded: () => false, signal: new AbortController().signal, },
    };
  },);

  afterAll(async () => {
    await destroyTestDb(seamDb,);
  },);

  beforeEach(() => {
    engineCalls = 0;
    videoEngineCalls.length = 0;
    engineOutcome = { ok: true, };
    quotaRefusal = null;
    persistAsset = { id: "video-asset-1", filename: "clip.mp4", mime_type: "video/mp4", };
    engineCancel = null;
    deps.queueDecision = undefined;
    __resetVideoJobsForTests();
  },);

  afterEach(() => {
    __resetVideoJobsForTests();
  },);

  /** @param overrides @returns a fresh pending snapshot for the dispatch seam */
  function renderJob(overrides: Partial<VideoJob> = {},): VideoJob {
    return {
      id: randomUUID(),
      ownerId: "video-route-user",
      status: "pending",
      request: { prompt: "a clip", },
      providers: [],
      deadline: Date.now() + 60_000,
      createdAt: Date.now(),
      ...overrides,
    };
  }

  test("ignores unknown and settled jobs", () => {
    const missing = renderJob();
    startVideoRender(missing, deps,);
    expect(missing.started,).toBeUndefined();
    expect(missing.resume,).toBeUndefined();

    const settled = renderJob({ status: "failed", },);
    storeVideoJob(settled,);
    startVideoRender(settled, deps,);
    expect(settled.resume,).toBeUndefined();
    expect(engineCalls,).toBe(0,);
  });

  /** The continuation awaits the honkbox queue decision before dispatching,
   * so the engine stub increments on a later tick, not synchronously. */
  async function flushEngineDispatch(): Promise<void> {
    for (let i = 0; i < 100 && engineCalls === 0; i++) {
      await Bun.sleep(1,);
    }
  }

  test("registers a re-entry closure for deferred jobs without starting them", async () => {
    const job = renderJob({ deferred: true, scheduledFor: Date.now() + 60_000, },);
    storeVideoJob(job,);
    startVideoRender(job, deps,);

    expect(job.started,).toBeUndefined();
    expect(typeof job.resume,).toBe("function",);
    expect(engineCalls,).toBe(0,);

    job.resume?.();
    await flushEngineDispatch();
    expect(engineCalls,).toBe(1,);
  });

  test("starts a pending job once and ignores a second start", async () => {
    const job = renderJob();
    storeVideoJob(job,);
    startVideoRender(job, deps,);
    const resume = job.resume;
    startVideoRender(job, deps,);

    expect(typeof resume,).toBe("function",);
    expect(job.started,).toBe(true,);
    expect(job.resume,).toBe(resume,);
    await flushEngineDispatch();
    expect(engineCalls,).toBe(1,);
  });

  test("a honkbox retry-after verdict fails the job 429 without dispatching", async () => {
    deps.queueDecision = {
      action: "deny",
      reason: "retry-after",
      waitMs: 0,
      retryAfterMs: 5_000,
    };

    const job = renderJob({
      providers: [{
        name: "video-test-provider",
        baseUrl: "http://127.0.0.1:8188",
        apiFamily: "comfyui",
        workflow: "txt2video",
        localBox: "box-a",
      },] as unknown as VideoJob["providers"],
    },);

    storeVideoJob(job,);
    startVideoRender(job, deps,);

    // Yield one macrotask so the async continuation settles; not a duration.
    await Bun.sleep(0,);
    const failed = getVideoJob(job.id,);
    expect(failed?.status,).toBe("failed",);
    expect(failed?.errorStatus,).toBe(429,);
    expect(failed?.error,).toContain("retry-after",);
    expect(engineCalls,).toBe(0,);
  });

  test("a live honkbox retry-after probe denies before dispatch", async () => {
    let probes = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request,) {
        if (new URL(request.url,).pathname !== "/v1/capabilities") {
          return new Response("not found", { status: 404, },);
        }

        probes += 1;
        return Response.json({
          api_version: "v1",
          queue: { gpu_slots: 1, queue_wait_secs: 30, retry_after_secs: 2, },
        },);
      },
    },);

    const previousBaseUrl = process.env.HONKBOX_BASE_URL;
    const previousApiKey = process.env.HONKBOX_API_KEY;
    process.env.HONKBOX_BASE_URL = `http://127.0.0.1:${String(server.port,)}/v1`;
    process.env.HONKBOX_API_KEY = "video-route-queue-key";

    try {
      const job = renderJob({
        providers: [{ localBox: "box-a", },] as unknown as VideoJob["providers"],
      },);

      storeVideoJob(job,);
      startVideoRender(job, deps,);

      let failed = getVideoJob(job.id,);
      for (let tick = 0; tick < 50 && failed?.status === "pending"; tick += 1) {
        await Bun.sleep(10,);
        failed = getVideoJob(job.id,);
      }

      expect(probes,).toBe(1,);
      expect(failed?.status,).toBe("failed",);
      expect(failed?.errorStatus,).toBe(429,);
      expect(failed?.error,).toContain("retry-after",);
      expect(engineCalls,).toBe(0,);
    } finally {
      server.stop(true,);
      if (previousBaseUrl === undefined) {
        delete process.env.HONKBOX_BASE_URL;
      } else {
        process.env.HONKBOX_BASE_URL = previousBaseUrl;
      }

      if (previousApiKey === undefined) {
        delete process.env.HONKBOX_API_KEY;
      } else {
        process.env.HONKBOX_API_KEY = previousApiKey;
      }
    }
  });
},);
