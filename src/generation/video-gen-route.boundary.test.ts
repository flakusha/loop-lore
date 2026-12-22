// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Trust-boundary tests for handleVideoGeneration: body shape, `workflow`
 * type, numeric fields, and the defer-target parse order. The pin lookup and
 * the MiniMax AUX conversion are stubbed with counters so the defer test can
 * prove neither seam ran for an unacceptably scheduled request.
 *
 * Resource contract (parallel-safe): one :memory: SQLite per FILE, torn down
 * in afterAll; no ports, no sleeps. Module mocks follow the video-route
 * convention: registered up front under the ISOLATED guard.
 */
import { afterAll, beforeAll, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { join, } from "node:path";
import * as realConfigLoad from "../config/load";
import { createConfigSchema, } from "../config/schema-class";
import type { DB, } from "../db/schema";
import * as realQuota from "../federation/storage-quota";
import * as realComfyModels from "../routes/comfyui-models";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { insertUsers, } from "../test-utils/insert-helpers";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";
import * as realMinimax from "./minimax/prompt-format";
import * as realVideoEngine from "./video-engine";
import { validateVideoGenNumericBody, VideoGenNumericBody, } from "./video-gen-request";
import type * as videoGenRoute from "./video-gen-route";
import * as realWorkflowSelection from "./workflow-selection";

/** Provider submissions observed by the engine stub. */
let engineCalls = 0;
/** Stored model-pin lookups observed by the stub. */
let pinCalls = 0;
/** MiniMax AUX conversions observed by the stub. */
let auxCalls = 0;

if (ISOLATED) {
  mock.module("../config/load", () => ({
    ...realConfigLoad,
    loadConfig: () => ({
      ...structuredClone(createConfigSchema().defaults,),
      assets: { uploadDir: join(".tmp", "video-boundary-upload",), },
      generation: {
        providers: {
          video: [
            {
              name: "video-boundary-provider",
              baseUrl: "http://127.0.0.1:8188",
              apiFamily: "comfyui",
              workflow: "txt2video",
              timeout: 1_000,
              generationTimeout: 5_000,
            },
          ],
        },
      },
    }),
  }),);

  mock.module("./video-engine", () => ({
    ...realVideoEngine,
    generateVideoWithFailover: async () => {
      engineCalls += 1;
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
    assertGenerationFitsStorage: async () => {},
  }),);

  mock.module("../routes/comfyui-models", () => ({
    ...realComfyModels,
    resolveStoredComfyUIModelPins: async () => {
      pinCalls += 1;
      return {};
    },
  }),);

  mock.module("./minimax/prompt-format", () => ({
    ...realMinimax,
    formatMinimaxPrompt: async () => {
      auxCalls += 1;
      return { ok: true, prompt: "formatted prompt", };
    },
  }),);

  mock.module("./workflow-selection", () => ({
    ...realWorkflowSelection,
    getWorkflowDefaults: () => ({
      "image.generate": { supported: [], default: "", },
      "image.edit": { supported: [], default: "", },
      "video.generate": { supported: ["txt2video", "minimax-h3-video-fl2va",], default: "txt2video", },
      "audio.generate": { supported: [], default: "", },
    }),
    resolveWorkflowForUseCase: async () => "minimax-h3-video-fl2va",
  }),);
}

let handleVideoGeneration: typeof videoGenRoute.handleVideoGeneration;

if (ISOLATED) {
  // Dynamic import on purpose: the `mock.module` doubles above must register
  // before the module under test evaluates, so a static import cannot work.
  ({ handleVideoGeneration, } = await import("./video-gen-route"));
}

describeOrSkip("handleVideoGeneration — trust boundary", () => {
  let testDb: TestDb;
  let db: Kysely<DB>;

  beforeAll(async () => {
    testDb = await createTestDb();
    db = testDb.db;
    await insertUsers(db, "video-boundary-user", "Video Boundary User", { id: "video-boundary-user", } as never,);
  },);

  afterAll(() => destroyTestDb(testDb,));

  test("400s a null or primitive body instead of throwing", async () => {
    for (const body of [null, "a clip", 42, [],]) {
      const res = await handleVideoGeneration(body, undefined, "video-boundary-user", "user",);
      expect(res.status,).toBe(400,);
      const payload = (await res.json()) as { error: string };
      expect(payload.error,).toBe("Request body must be a JSON object",);
    }

    expect(engineCalls,).toBe(0,);
  });

  test("400s a non-string workflow without submitting anything", async () => {
    const res = await handleVideoGeneration(
      {
        prompt: "a clip",
        workflow: {
          "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "model.safetensors", }, },
          "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], }, },
        },
      },
      db,
      "video-boundary-user",
      "user",
    );

    expect(res.status,).toBe(400,);
    const payload = (await res.json()) as { error: string };
    expect(payload.error,).toContain("workflow",);
    expect(engineCalls,).toBe(0,);
    expect(pinCalls,).toBe(0,);
    expect(auxCalls,).toBe(0,);
  });

  test("400s an out-of-range or non-finite numeric field", async () => {
    const cases: Array<[Record<string, unknown>, string,]> = [
      [{ frames: 0, }, "frames",],
      [{ width: -32, }, "width",],
      [{ height: 512.5, }, "height",],
      [{ steps: Number.NaN, }, "steps",],
      [{ cfgScale: Number.POSITIVE_INFINITY, }, "cfgScale",],
      [{ seed: "1", }, "seed",],
      [{ seconds: "5", }, "seconds",],
    ];

    for (const [extra, field,] of cases) {
      const res = await handleVideoGeneration(
        { prompt: "a clip", ...extra, },
        undefined,
        "video-boundary-user",
        "user",
      );

      expect(res.status,).toBe(400,);
      const payload = (await res.json()) as { error: string };
      expect(payload.error,).toContain(field,);
    }

    expect(engineCalls,).toBe(0,);
  });

  test("accepts a valid numeric body against the schema export", () => {
    expect(VideoGenNumericBody.type,).toBe("object",);
    expect(validateVideoGenNumericBody({},).ok,).toBe(true,);
    expect(
      validateVideoGenNumericBody({
        seconds: 5,
        frames: 81,
        width: 1280,
        height: 720,
        steps: 20,
        cfgScale: 7,
        seed: 1,
      },).ok,
    ).toBe(true,);
  });

  test("400s an unacceptably scheduled request before pin and AUX work", async () => {
    for (const scheduledFor of [Date.now() + 100, "soon", Date.now() + 30 * 24 * 60 * 60 * 1000,]) {
      const res = await handleVideoGeneration(
        {
          prompt: "a clip",
          frames: 81,
          width: 1280,
          height: 720,
          steps: 20,
          cfgScale: 7,
          seed: 1,
          scheduledFor,
        },
        db,
        "video-boundary-user",
        "user",
      );

      expect(res.status,).toBe(400,);
      const payload = (await res.json()) as { error: string };
      expect(payload.error,).toBe("scheduledFor must be a timestamp between 1s and 7 days from now",);
    }

    expect(pinCalls,).toBe(0,);
    expect(auxCalls,).toBe(0,);
    expect(engineCalls,).toBe(0,);
  });
},);
