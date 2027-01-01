// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for image-gen-route.ts — LoRA opt-in / unsupported-backend behavior.
 *
 * Scope: input validation, LoRA passthrough, unsupported-backend guard.
 * generateImages is mocked so no real image generation occurs.
 */
import { afterEach, beforeEach, expect, it, mock, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";
// Capture real modules before mocking so each mock re-exposes the module's
// other exports and overrides only the specific function under test. Bun's
// mock.module leaks across files without --isolate; mocking a whole module
// clobbers every other export it provides (e.g. safeJsonParse in ../utils),
// breaking unrelated tests that import the same barrel/module.
import * as realDelete from "../assets/service/delete";
import * as realPersistGenerated from "../assets/service/persist-generated";
import * as realAvatarService from "../characters/services/avatar-service";
import * as realConfigLoad from "../config/load";
import { createConfigSchema, } from "../config/schema-class";
// (no realDb import: ../db/index is intentionally unstubbed; see NOTE above)
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { Config, } from "../config/schema";
import {
  AssetType,
  CancelReason,
  CancelSource,
  GenerationStatus,
  MessageRole,
  type TemplateModality,
} from "../db/enums";
import type { DB, } from "../db/schema";
import { initNsfwRuntimeConfig, resetNsfwRuntimeConfig, } from "../nsfw/runtime-config";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertAssets, insertChats, insertMessages, insertUsers, } from "../test-utils/insert-helpers";
import { cancelGeneration, } from "./cancellation-actions/cancel";
import { activeGenerations, chatToAttempt, } from "./cancellation-tracker";
import type { ActiveGeneration, } from "./cancellation-tracker/types";
import * as realHonkboxDispatch from "./honkbox-image-dispatch";
import * as realImageEngine from "./image-engine";
import {
  AUTO_START_COMFYUI_NAME,
  AUTO_START_SDCPP_NAME,
} from "./image-engine/auto-start-providers";
import { saveComfyUISetup, } from "./image-engine/comfyui-setup";
import type * as imageGenRoute from "./image-gen-route";

import * as realAuxRunner from "../aux-pipeline/runner";

/** Selection the mocked resolver returns; undefined = no stored selection. */
let resolvedWorkflowForTests: string | undefined;
/** Resolver calls, for precedence assertions. */
const workflowResolverCalls: Array<Record<string, unknown>> = [];
/** Options handed to the failover engine, captured at the route boundary. */
const failoverOptsCalls: Array<Record<string, unknown>> = [];
/** Calls into the mocked honkbox dispatch seam. */
const honkboxCalls: Array<Record<string, unknown>> = [];
/** Target returned by the mocked honkbox capability gate. */
let honkboxTargetForTests: Awaited<ReturnType<typeof realHonkboxDispatch.honkboxImageTarget>> | undefined;

/** AUX call history for the drafting path (messages per call). */
const auxCalls: { role: string; content: string }[][] = [];

/** Result the mocked AUX caller returns; null = model unavailable. */
let auxResultForTests: { content: string } | null = { content: "drafted prompt", };

async function mockCallAux(
  _task: unknown,
  _config: unknown,
  _db: unknown,
  messages: { role: string; content: string }[],
  _opts: unknown,
) {
  auxCalls.push(messages,);
  return auxResultForTests
    ? {
      ...auxResultForTests,
      model: "test-model",
      provider: "test",
      latencyMs: 0,
      promptTokens: 0,
      completionTokens: 0,
    }
    : null;
}

const generateImagesCalls: Array<[unknown, Record<string, unknown>,]> = [];
const persistGeneratedCalls: Array<{ links: Array<{ entityType: string; entityId: string; label: string }> }> = [];
/** bindGeneratedActorAvatar call history (Avatar Dogfood slice 1). */
const bindAvatarCalls: Array<{ actorId: string; assetIds: string[] }> = [];
/** When set, the mocked binding op throws this (failure path). */
let bindError: Error | null = null;

/**
 * @param _db
 * @param opts
 */
async function mockBindGeneratedAvatar(_db: unknown, opts: { actorId: string; assetIds: string[] },) {
  bindAvatarCalls.push({ actorId: opts.actorId, assetIds: [...opts.assetIds,], },);
  if (bindError) { throw bindError; }
  return opts.assetIds.map((_, i,) => `avatar-${i + 1}`);
}

/** When set, mockGenerateImages fails with this outcome (provider-error path). */
let generateError: { ok: false; error: string; status: number } | null = null;
/** Invoked inside the engine stub to cancel the chat mid-generation. */
let generateCancel: (() => void) | null = null;
/** Invoked inside the persist stub to cancel after the asset row exists. */
let persistCancel: (() => void) | null = null;
/** Invoked inside the honkbox dispatch stub to cancel after ingest. */
let honkboxCancel: (() => void) | null = null;
/** Asset ids the delete stub removed (post-persist discard cleanup). */
const deletedAssetIds: string[] = [];

// ── Mock implementations ───────────────────────────────────────────────────────

/**
 * @param _sdConfig
 * @param opts
 */
async function mockGenerateImages(
  _sdConfig: unknown,
  opts: Record<string, unknown>,
) {
  generateImagesCalls.push([_sdConfig, opts,],);
  generateCancel?.();
  if (generateError) { return generateError; }
  return {
    ok: true,
    images: [Buffer.from("fake-image-bytes",),],
    mimeType: "image/png",
  };
}

const mockAsset = {
  id: "asset-1",
  filename: "generated-abc12345.png",
  mime_type: "image/png",
};

/**
 * @param _opts
 */
async function mockPersistGeneratedImages(
  opts: { links: Array<{ entityType: string; entityId: string; label: string }> },
) {
  persistGeneratedCalls.push({ links: opts.links, },);
  persistCancel?.();
  return [{ asset: mockAsset, duplicate: false, },];
}

// NOTE: no getDatabase stub on purpose. The SUT only threads the handle to
// the (mocked) createAsset, and a process-global stub breaks later files'
// setTestDatabase visibility (caption-route, e2e). The real file database is
// never touched because createAsset/linkAsset are mocked.

// ── Default config (sdcpp provider selected) ───────────────────────────────────

const defaultConfig = {
  assets: { uploadDir: "/tmp", },
  generation: {
    providers: {
      sd: [
        {
          name: "test-sdcpp",
          label: "Test sd.cpp",
          baseUrl: "http://127.0.0.1:7860",
          apiFamily: "sdcpp",
          purpose: "generate",
          defaults: {
            width: 512,
            height: 512,
            steps: 20,
            cfgScale: 7,
            negativePrompt: "",
            sampler: "Euler",
          },
          timeout: 30_000,
          generationTimeout: 300_000,
        },
      ],
    },
  },
};

// ── Register mocks BEFORE importing module-under-test ────────────────────────────
//
// Bun's mock.module is process-global for a whole `bun test` invocation and
// cannot be unmocked: without isolation these stubs leak into every later
// test file (the fixed extractImageMetadata made emotion-avatar metadata
// tests see PNG/512x512 for every buffer; a partial loadConfig dropped
// required config sections like byoKey downstream). The repo convention for
// such files is `describeOrSkip` + an ISOLATED guard: plain `bun test src/`
// skips registration entirely, and the canonical gate (`bun run check` /
// `test:unit`) runs with `--isolate`, where each file gets its own module
// registry and the mocks cannot leak.
let handleImageGeneration: typeof imageGenRoute.handleImageGeneration;
let probeImageProviders: typeof imageGenRoute.probeImageProviders;
const realFailover = realImageEngine.generateImagesWithFailover;

if (ISOLATED) {
  mock.module("../config/load", () => ({
    ...realConfigLoad,
    loadConfig: () => ({ ...structuredClone(createConfigSchema().defaults,), ...defaultConfig, }),
  }),);

  mock.module("./image-engine", () => ({
    ...realImageEngine,
    generateImages: mockGenerateImages,
    generateImagesWithFailover: async (
      ...args: Parameters<typeof realImageEngine.generateImagesWithFailover>
    ) => {
      failoverOptsCalls.push(args[2] as unknown as Record<string, unknown>,);
      return realFailover(...args,);
    },
  }),);

  mock.module("../assets/service/persist-generated", () => ({
    ...realPersistGenerated,
    persistGeneratedImages: mockPersistGeneratedImages,
  }),);

  mock.module("../assets/service/delete", () => ({
    ...realDelete,
    deleteAsset: async (opts: { assetId: string },) => {
      deletedAssetIds.push(opts.assetId,);
      return true;
    },
  }),);

  mock.module("../characters/services/avatar-service", () => ({
    ...realAvatarService,
    bindGeneratedActorAvatar: mockBindGeneratedAvatar,
  }),);

  mock.module("./workflow-selection", () => ({
    LEGACY_IMAGE_WORKFLOWS: ["txt2img", "img2img",],
    getWorkflowDefaults: () => ({
      "image.generate": { supported: ["explicit-image-wf", "stored-image-wf",], default: "", },
      "image.edit": { supported: ["explicit-image-edit-wf",], default: "", },
      "video.generate": { supported: [], default: "", },
      "audio.generate": { supported: [], default: "", },
    }),
    resolveWorkflowForUseCase: async (opts: Record<string, unknown>,) => {
      workflowResolverCalls.push(opts,);
      return resolvedWorkflowForTests;
    },
  }),);

  mock.module("./honkbox-image-dispatch", () => ({
    ...realHonkboxDispatch,
    honkboxImageTarget: async () => honkboxTargetForTests,
    dispatchHonkboxImageJob: async (opts: Record<string, unknown>,) => {
      honkboxCalls.push(opts,);
      honkboxCancel?.();
      return {
        ok: true,
        asset: mockAsset,
        artifactId: "art-1",
        sha256: "",
        sizeBytes: 1,
        annotations: [],
        artifacts: [{ artifactId: "art-1", asset: mockAsset, sha256: "", sizeBytes: 1, },],
      };
    },
  }),);

  mock.module("../aux-pipeline/runner", () => ({
    ...realAuxRunner,
    callAux: mockCallAux,
  }),);

  ({ handleImageGeneration, probeImageProviders, } = await import("./image-gen-route"));
}

/**
 * A freshly MIGRATED test database for the cases that pass no explicit handle.
 * `handleImageGeneration` falls back to `getDatabase()`, which without an
 * override materialises the on-disk production DB — an unmigrated schema, and
 * a write path that now reads `instance_storage_budgets`.
 */
async function migratedDb(): Promise<Kysely<DB>> {
  const { db, } = await createTestDb();
  // The handler's NSFW base gate denies unknown users (user_not_found);
  // seed the shared test user as an age-gate-passing adult (access.test.ts
  // pattern) so cases reach the behavior under test.
  await insertUsers(db, "test-user", "Test User", {
    id: "test-user" as never,
    birth_date: "1990-01-01",
    age_gate_accepted_at: "2026-01-01T00:00:00Z",
  },);

  return db;
}

/** Seed an age-gate-passing user so the handler's NSFW base gate admits the call. */
async function seedGateUser(db: Kysely<DB>, id: string,): Promise<void> {
  await insertUsers(db, id, id, {
    id: id as never,
    birth_date: "1990-01-01",
    age_gate_accepted_at: "2026-01-01T00:00:00Z",
  },);
}

/**
 * @param overrides
 */
function makeBody(overrides?: Record<string, unknown>,) {
  return {
    prompt: "a beautiful portrait",
    n: 1,
    output_format: "png",
    ...overrides,
  };
}

/**
 * Seed a user (prompt_templates.owner_id FK parent) and a template row.
 * @param db
 * @param id
 * @param modality
 * @param name
 * @param payload
 */
async function seedTemplate(
  db: Kysely<DB>,
  id: string,
  modality: TemplateModality,
  name: string,
  payload: string,
): Promise<void> {
  await db.insertInto("users",).values({
    id: "test-user",
    username: "test-user",
    display_name: "Test User",
    role: "solo",
    status: "active",
    settings: "{}",
  },).execute();

  await db.insertInto("prompt_templates",).values({
    id,
    owner_id: "test-user",
    modality,
    name,
    payload,
  },).execute();
}

const LORA_CONFIG = {
  name: "my_character",
  strength: 0.7,
  backend: "sd-server" as const,
};

const COMFYUI_CONFIG = {
  name: "style_lora",
  strength: 0.5,
  backend: "comfyui" as const,
};

// ── Tests ───────────────────────────────────────────────────────────────────────

const originalFetch = globalThis.fetch;

/**
 * Answer both local-engine discovery probes healthy so the failover walk
 * dispatches its candidates instead of skipping them: the sd.cpp gate hits
 * /sdcpp/v1/capabilities, the ComfyUI gate hits /system_stats.
 */
function stubDiscoveryProbesHealthy(): void {
  globalThis.fetch = (async (input: string | URL | Request,) => {
    const url = String(input instanceof Request ? input.url : input,);
    if (url.endsWith("/sdcpp/v1/capabilities",)) { return Response.json({},); }
    if (url.endsWith("/system_stats",)) { return Response.json({},); }
    throw new Error(`unexpected probe fetch ${url}`,);
  }) as typeof fetch;
}

describeOrSkip("handleImageGeneration — LoRA opt-in / opt-out", () => {
  beforeEach(() => {
    generateImagesCalls.length = 0;
    persistGeneratedCalls.length = 0;
    generateError = null;
  },);

  afterEach(() => {
    globalThis.fetch = originalFetch;
  },);

  // (1) Opt-out: no lora field → generateImages called WITHOUT lora

  it("does NOT pass lora to generateImages when lora field is absent", async () => {
    stubDiscoveryProbesHealthy();
    const body = makeBody({ prompt: "no lora prompt", },);
    await handleImageGeneration(body, await migratedDb(), "test-user",);

    expect(generateImagesCalls.length,).toBeGreaterThan(0,);
    const [, opts,] = generateImagesCalls[0]!;
    expect(opts.lora,).toBeUndefined();
  });

  // (2) Opt-in: sd.cpp + lora → generateImages called WITH lora

  it("passes lora config to generateImages when sd.cpp backend is selected", async () => {
    stubDiscoveryProbesHealthy();
    const body = makeBody({
      prompt: "lora prompt",
      lora: LORA_CONFIG,
    },);

    await handleImageGeneration(body, await migratedDb(), "test-user",);

    expect(generateImagesCalls.length,).toBeGreaterThan(0,);
    const [, opts,] = generateImagesCalls[0]!;
    expect(opts.lora,).toEqual([LORA_CONFIG,],);
  });

  it("normalizes a LoRA array and passes every entry through", async () => {
    stubDiscoveryProbesHealthy();
    const configs = [
      { name: "first", strength: 0.5, backend: "sd-server", },
      { name: "second", strength: 0.6, backend: "sd-server", },
    ];

    const body = makeBody({ prompt: "array lora prompt", lora: configs, },);
    await handleImageGeneration(body, await migratedDb(), "test-user",);

    expect(generateImagesCalls.length,).toBeGreaterThan(0,);
    const [, opts,] = generateImagesCalls[0]!;
    expect(opts.lora,).toEqual(configs,);
  });

  it("rejects an invalid LoRA strength with 400 before generation", async () => {
    const body = makeBody({
      prompt: "bad strength",
      lora: [{ name: "char", strength: 2, backend: "sd-server", },],
    },);

    const res = await handleImageGeneration(body, await migratedDb(), "test-user",);

    expect(res.status,).toBe(400,);
    const json = await res.json() as { error: string };
    expect(json.error,).toContain("strength must be between",);
    expect(generateImagesCalls.length,).toBe(0,);
  });

  it("passes lora config to generateImages when ComfyUI backend is selected", async () => {
    mock.module("../config/load", () => ({
      ...realConfigLoad,
      // Full schema defaults underneath: this stub is process-global and
      // persists for every later file (e2e runs last); a bare
      // defaultConfig drops required sections (server, auth, ...) there.
      loadConfig: () => ({
        ...structuredClone(createConfigSchema().defaults,),
        ...defaultConfig,
        generation: {
          providers: {
            sd: [
              {
                name: "test-comfyui",
                label: "Test ComfyUI",
                baseUrl: "http://127.0.0.1:8188",
                apiFamily: "comfyui",
                purpose: "generate",
                defaults: {
                  width: 512,
                  height: 512,
                  steps: 20,
                  cfgScale: 7,
                  negativePrompt: "",
                  sampler: "Euler",
                },
                timeout: 30_000,
                generationTimeout: 120_000,
              },
            ],
          },
        },
      }),
    }),);

    const { handleImageGeneration: handleComfyUI, } = await import("./image-gen-route");
    stubDiscoveryProbesHealthy();

    const body = makeBody({
      prompt: "comfyui lora prompt",
      lora: COMFYUI_CONFIG,
    },);

    await handleComfyUI(body, await migratedDb(), "test-user",);

    expect(generateImagesCalls.length,).toBeGreaterThan(0,);
    const [, opts,] = generateImagesCalls[0]!;
    expect((opts.lora as { name: string }[])[0]?.name,).toBe("style_lora",);
  });

  // (4) Missing or empty prompt → HTTP 400

  it("returns HTTP 400 when prompt is missing or empty", async () => {
    const db = await migratedDb();
    try {
      for (const prompt of [undefined, "",]) {
        const res = await handleImageGeneration(makeBody({ prompt, },), db, "test-user",);

        expect(res.status,).toBe(400,);
        const json = await res.json() as { error: string };
        expect(json.error,).toContain("prompt",);
      }
    } finally {
      await db.destroy();
    }
  });

  // (5) No sd provider → HTTP 501

  it("returns HTTP 501 when no image generation provider is configured", async () => {
    mock.module("../config/load", () => ({
      ...realConfigLoad,
      // Full schema defaults underneath: this stub is process-global and
      // persists for every later file (e2e runs last); a bare
      // defaultConfig drops required sections (server, auth, ...) there.
      loadConfig: () => ({
        ...structuredClone(createConfigSchema().defaults,),
        ...defaultConfig,
        generation: { providers: { sd: [], }, },
      }),
    }),);

    const { handleImageGeneration: handleNoProvider, } = await import("./image-gen-route");
    const body = makeBody({ prompt: "any prompt", },);
    const res = await handleNoProvider(body, await migratedDb(), "test-user",);

    expect(res.status,).toBe(501,);
  });

  // (5b) No provider at all + lora → 501 (the configuration gap wins over the
  // LoRA capability guard; a 400 here would blame the model backend for a
  // missing config section).

  it("returns HTTP 501 (not 400) when LoRA is requested with no provider configured", async () => {
    mock.module("../config/load", () => ({
      ...realConfigLoad,
      loadConfig: () => ({
        ...structuredClone(createConfigSchema().defaults,),
        ...defaultConfig,
        generation: { providers: { sd: [], }, },
      }),
    }),);

    const { handleImageGeneration: handleNoProviderLora, } = await import("./image-gen-route");
    const body = makeBody({ prompt: "any prompt", lora: LORA_CONFIG, },);
    const res = await handleNoProviderLora(body, await migratedDb(), "test-user",);

    expect(res.status,).toBe(501,);
    const json = await res.json() as { error: string };
    expect(json.error,).toContain("No image generation provider configured",);
  });

  // (6) openai backend + lora → HTTP 400 (non-fallible guard)

  it("returns HTTP 400 when LoRA is requested with an unsupported backend (openai)", async () => {
    mock.module("../config/load", () => ({
      ...realConfigLoad,
      // Full schema defaults underneath: this stub is process-global and
      // persists for every later file (e2e runs last); a bare
      // defaultConfig drops required sections (server, auth, ...) there.
      loadConfig: () => ({
        ...structuredClone(createConfigSchema().defaults,),
        ...defaultConfig,
        generation: {
          ...structuredClone(createConfigSchema().defaults,).generation,
          providers: {
            ...structuredClone(createConfigSchema().defaults,).generation.providers,
            sd: [
              {
                name: "test-openai",
                label: "Test OpenAI",
                baseUrl: "http://127.0.0.1:8080/v1",
                apiFamily: "openai",
                purpose: "generate",
                defaults: {
                  width: 512,
                  height: 512,
                  steps: 20,
                  cfgScale: 7,
                  negativePrompt: "",
                  sampler: "Euler",
                },
                timeout: 30_000,
                generationTimeout: 120_000,
              },
            ],
          },
        },
      }),
    }),);

    const { handleImageGeneration: handleOpenAI, } = await import("./image-gen-route");
    const body = makeBody({
      prompt: "lora with openai",
      lora: LORA_CONFIG,
    },);

    const res = await handleOpenAI(body, await migratedDb(), "test-user",);

    expect(res.status,).toBe(400,);
    const json = await res.json() as { error: string };
    expect(json.error,).toContain("LoRA is not supported",);
    expect(json.error,).toContain("openai",);
  });

  // (7) openai backend, no lora → HTTP 200 (normal path still works)

  it("returns HTTP 200 when no lora is requested, regardless of backend", async () => {
    mock.module("../config/load", () => ({
      ...realConfigLoad,
      // Full schema defaults underneath: this stub is process-global and
      // persists for every later file (e2e runs last); a bare
      // defaultConfig drops required sections (server, auth, ...) there.
      loadConfig: () => ({
        ...structuredClone(createConfigSchema().defaults,),
        ...defaultConfig,
        generation: {
          ...structuredClone(createConfigSchema().defaults,).generation,
          providers: {
            ...structuredClone(createConfigSchema().defaults,).generation.providers,
            sd: [
              {
                name: "test-openai",
                label: "Test OpenAI",
                baseUrl: "http://127.0.0.1:8080/v1",
                apiFamily: "openai",
                purpose: "generate",
                defaults: {
                  width: 512,
                  height: 512,
                  steps: 20,
                  cfgScale: 7,
                  negativePrompt: "",
                  sampler: "Euler",
                },
                timeout: 30_000,
                generationTimeout: 120_000,
              },
            ],
          },
        },
      }),
    }),);

    const { handleImageGeneration: handleOpenAINoLora, } = await import("./image-gen-route");
    const body = makeBody({ prompt: "normal openai request", },);
    const res = await handleOpenAINoLora(body, await migratedDb(), "test-user",);

    expect(res.status,).toBe(200,);
  });

  // (8) Authentication: missing userId → HTTP 401

  it("returns HTTP 401 when userId is missing", async () => {
    const res = await handleImageGeneration(makeBody(), undefined, undefined,);

    expect(res.status,).toBe(401,);
    const json = await res.json() as { error: string };
    expect(json.error,).toContain("Authentication",);
  });

  it("returns HTTP 403 when the NSFW capability gate denies the principal", async () => {
    const { db, } = await createTestDb();
    initNsfwRuntimeConfig({ allowNsfw: false, consentRequired: true, useLlmClassifier: false, },);
    try {
      const res = await handleImageGeneration(
        makeBody({ prompt: "any prompt", chatId: "no-such-chat", },),
        db,
        "test-user",
      );

      expect(res.status,).toBe(403,);
      const json = await res.json() as { error: string };
      expect(json.error,).toContain("NSFW access denied",);
    } finally {
      resetNsfwRuntimeConfig();
      await db.destroy();
    }
  });

  it("returns HTTP 403 when the chat does not exist for this user", async () => {
    const { db, } = await createTestDb();
    try {
      const res = await handleImageGeneration(
        makeBody({ prompt: "any prompt", chatId: "no-such-chat", },),
        db,
        "test-user",
      );

      expect(res.status,).toBe(403,);
    } finally {
      await db.destroy();
    }
  });

  it("keeps NSFW and chat refusals ahead of the global hold", async () => {
    const { setConfig, } = await import("../admin/config");
    const { GENERATION_PAUSED_KEY, } = await import("./global-hold");
    const { db, } = await createTestDb();
    await insertUsers(db, "test-user", "Test User", {
      id: "test-user" as never,
      birth_date: "1990-01-01",
      age_gate_accepted_at: "2026-01-01T00:00:00Z",
    },);

    await setConfig(db, GENERATION_PAUSED_KEY, "true", "test pause",);
    try {
      const foreign = await handleImageGeneration(makeBody({ chatId: "no-such-chat", },), db, "test-user",);
      expect(foreign.status,).toBe(403,);

      initNsfwRuntimeConfig({ allowNsfw: false, consentRequired: true, useLlmClassifier: false, },);
      const denied = await handleImageGeneration(makeBody({ chatId: "no-such-chat", },), db, "test-user",);
      expect(denied.status,).toBe(403,);
      const json = await denied.json() as { error: string };
      expect(json.error,).toContain("NSFW access denied",);
    } finally {
      resetNsfwRuntimeConfig();
      await db.destroy();
    }
  });

  it("returns 409 for an authorized start while paused", async () => {
    const { setConfig, } = await import("../admin/config");
    const { GENERATION_PAUSED_KEY, } = await import("./global-hold");
    const db = await migratedDb();

    await setConfig(db, GENERATION_PAUSED_KEY, "true", "test pause",);
    try {
      const res = await handleImageGeneration(makeBody(), db, "test-user",);
      expect(res.status,).toBe(409,);
      const json = await res.json() as { error: string };
      expect(json.error,).toBe("Generation is paused by the operator - try again later",);
    } finally {
      await db.destroy();
    }
  });

  it("returns 409 for a paused chat after auth and before provider or persist work", async () => {
    const db = await migratedDb();
    await seedGateUser(db, "image-foreign-user",);
    await insertChats(db, "Paused image chat", "test-user", {
      id: "paused-image-chat",
      story_state: JSON.stringify({ isPaused: true, },),
    } as never,);

    try {
      const paused = await handleImageGeneration(
        makeBody({ chatId: "paused-image-chat", },),
        db,
        "test-user",
      );

      expect(paused.status,).toBe(409,);
      expect((await paused.json() as { error: string }).error,).toBe("Chat is paused - resume to generate",);
      expect(generateImagesCalls,).toHaveLength(0,);
      expect(persistGeneratedCalls,).toHaveLength(0,);
      expect(honkboxCalls,).toHaveLength(0,);

      const foreign = await handleImageGeneration(
        makeBody({ chatId: "paused-image-chat", },),
        db,
        "image-foreign-user",
      );

      expect(foreign.status,).toBe(403,);
      expect(generateImagesCalls,).toHaveLength(0,);

      await db.updateTable("chats",).set({ story_state: "{}", },).where("id", "=", "paused-image-chat",)
        .execute();

      const unpaused = await handleImageGeneration(
        makeBody({ chatId: "paused-image-chat", prompt: "", },),
        db,
        "test-user",
      );

      expect(unpaused.status,).toBe(200,);
      expect((await unpaused.json() as { requiresConfirmation: boolean }).requiresConfirmation,).toBe(true,);
      expect(generateImagesCalls,).toHaveLength(0,);
    } finally {
      await db.destroy();
    }
  });

  // (10) Template path: unknown template → HTTP 404

  it("returns HTTP 404 when the prompt template is not found", async () => {
    const { db, } = await createTestDb();
    await seedGateUser(db, "test-user",);
    try {
      const res = await handleImageGeneration(
        makeBody({ prompt: "any prompt", templateId: "tpl-missing", },),
        db,
        "test-user",
      );

      expect(res.status,).toBe(404,);
      const json = await res.json() as { error: string };
      expect(json.error,).toContain("Template not found",);
    } finally {
      await db.destroy();
    }
  });

  // (11) Template path: non-image modality → HTTP 400

  it("returns HTTP 400 when the template is not an image template", async () => {
    const { db, } = await createTestDb();
    try {
      await seedTemplate(db, "tpl-llm", "llm", "LLM template", JSON.stringify({ body: "x", },),);
      const res = await handleImageGeneration(
        makeBody({ prompt: "any prompt", templateId: "tpl-llm", },),
        db,
        "test-user",
      );

      expect(res.status,).toBe(400,);
      const json = await res.json() as { error: string };
      expect(json.error,).toContain("not an image template",);
    } finally {
      await db.destroy();
    }
  });

  // (12) Template path: renders {{variables}} and negativePrompt

  it("renders the image template payload into the generation prompt", async () => {
    const { db, } = await createTestDb();
    try {
      await seedTemplate(
        db,
        "tpl-image",
        "image",
        "Image template",
        JSON.stringify({ templateBody: "a {{mood}} portrait", negativePrompt: "blurry", },),
      );

      const res = await handleImageGeneration(
        makeBody({ templateId: "tpl-image", context: { mood: "dark", }, },),
        db,
        "test-user",
      );

      expect(res.status,).toBe(200,);
      const [, opts,] = generateImagesCalls[generateImagesCalls.length - 1]!;
      expect(opts.prompt,).toBe("a dark portrait",);
      expect(opts.negativePrompt,).toBe("blurry",);
    } finally {
      await db.destroy();
    }
  });

  // (13) Provider failure → error status propagated

  it("propagates the provider error status when generation fails", async () => {
    generateError = { ok: false, error: "provider exploded", status: 502, };
    try {
      const res = await handleImageGeneration(makeBody(), await migratedDb(), "test-user",);

      expect(res.status,).toBe(502,);
      const json = await res.json() as { error: string };
      expect(json.error,).toBe("provider exploded",);
    } finally {
      generateError = null;
    }
  });

  // (14) Asset linking: messageId + chatId links recorded

  it("links the generated asset to the message and chat when both are provided", async () => {
    const { db, } = await createTestDb();
    try {
      await db.insertInto("users",).values({
        id: "test-user",
        username: "test-user",
        display_name: "Test User",
        role: "solo",
        status: "active",
        settings: "{}",
      },).execute();

      await insertChats(db, "Linked chat", "test-user", { id: "chat-1", } as never,);
      await insertActors(db, "Linked User", {
        id: "linked-actor",
        user_id: "test-user",
        owner_id: "test-user",
      } as never,);

      await insertMessages(db, "chat-1", "linked-actor", MessageRole.Assistant, "hello", {
        id: "msg-1",
      },);

      const res = await handleImageGeneration(
        makeBody({ prompt: "linked", messageId: "msg-1", chatId: "chat-1", },),
        db,
        "test-user",
      );

      expect(res.status,).toBe(200,);
      expect(persistGeneratedCalls,).toHaveLength(1,);
      expect(persistGeneratedCalls[0]!.links,).toContainEqual({
        entityType: "message",
        entityId: "msg-1",
        label: "generated",
      },);

      expect(persistGeneratedCalls[0]!.links,).toContainEqual({
        entityType: "chat",
        entityId: "chat-1",
        label: "generated",
      },);
    } finally {
      await db.destroy();
    }
  });

  it("links a message-only request to its resolved chat", async () => {
    stubDiscoveryProbesHealthy();
    const { db, } = await createTestDb();
    try {
      await db.insertInto("users",).values({
        id: "test-user",
        username: "test-user",
        display_name: "Test User",
        role: "solo",
        status: "active",
        settings: "{}",
      },).execute();

      await insertChats(db, "Resolved chat", "test-user", { id: "chat-resolved", } as never,);
      await insertActors(db, "Resolved User", {
        id: "resolved-actor",
        user_id: "test-user",
        owner_id: "test-user",
      } as never,);

      await insertMessages(db, "chat-resolved", "resolved-actor", MessageRole.Assistant, "hello", {
        id: "msg-resolved",
      },);

      const res = await handleImageGeneration(
        makeBody({ prompt: "resolved", messageId: "msg-resolved", },),
        db,
        "test-user",
      );

      expect(res.status,).toBe(200,);
      expect(persistGeneratedCalls,).toHaveLength(1,);
      expect(persistGeneratedCalls[0]!.links,).toContainEqual({
        entityType: "chat",
        entityId: "chat-resolved",
        label: "generated",
      },);
    } finally {
      await db.destroy();
    }
  });
},);

describeOrSkip("handleImageGeneration — comfyUiFirst routing", () => {
  beforeEach(() => {
    generateImagesCalls.length = 0;
    persistGeneratedCalls.length = 0;
    generateError = null;
  },);

  afterEach(() => {
    globalThis.fetch = originalFetch;
  },);

  /** Config with an sdcpp provider listed AHEAD of a ComfyUI provider. */
  const sdThenComfyConfig = (comfyUiFirst: boolean | undefined,) => ({
    assets: { uploadDir: "/tmp", },
    generation: {
      ...(comfyUiFirst === undefined ? {} : { imageRouting: { comfyUiFirst, }, }),
      providers: {
        sd: [
          {
            name: "test-sdcpp",
            label: "Test sd.cpp",
            baseUrl: "http://127.0.0.1:7860",
            apiFamily: "sdcpp",
            purpose: "generate",
            defaults: {
              width: 512,
              height: 512,
              steps: 20,
              cfgScale: 7,
              negativePrompt: "",
              sampler: "Euler",
            },
            timeout: 30_000,
            generationTimeout: 300_000,
          },
          {
            name: "test-comfyui",
            label: "Test ComfyUI",
            baseUrl: "http://127.0.0.1:8188",
            apiFamily: "comfyui",
            purpose: "generate",
            defaults: {
              width: 512,
              height: 512,
              steps: 20,
              cfgScale: 7,
              negativePrompt: "",
              sampler: "Euler",
            },
            timeout: 30_000,
            generationTimeout: 120_000,
          },
        ],
      },
    },
  });

  it("knob OFF keeps the configured order (sdcpp dispatched first)", async () => {
    stubDiscoveryProbesHealthy();
    mock.module("../config/load", () => ({
      ...realConfigLoad,
      loadConfig: () => ({
        ...structuredClone(createConfigSchema().defaults,),
        ...sdThenComfyConfig(undefined,),
      }),
    }),);

    const { handleImageGeneration: handleRouting, } = await import("./image-gen-route");
    const res = await handleRouting(makeBody(), await migratedDb(), "test-user",);

    expect(res.status,).toBe(200,);
    expect(generateImagesCalls.length,).toBeGreaterThan(0,);
    const [firstConfig,] = generateImagesCalls[0]!;
    if (!(typeof firstConfig === "object" && firstConfig !== null && "name" in firstConfig)) {
      throw new Error("dispatch did not receive a provider config",);
    }

    expect(firstConfig.name,).toBe("test-sdcpp",);
  });

  afterEach(() => {
    // State restore for later suites: this file's mock.module registrations
    // are process-global and cannot be unregistered, so the LAST loadConfig
    // wins for everything that runs afterwards. Re-register the gate-free
    // openai config (the state test (7) established before this describe
    // existed) after each routing test.
    mock.module("../config/load", () => ({
      ...realConfigLoad,
      loadConfig: () => ({
        ...structuredClone(createConfigSchema().defaults,),
        generation: {
          ...structuredClone(createConfigSchema().defaults,).generation,
          providers: {
            ...structuredClone(createConfigSchema().defaults,).generation.providers,
            sd: [
              {
                name: "test-openai",
                label: "Test OpenAI",
                baseUrl: "http://127.0.0.1:8080/v1",
                apiFamily: "openai",
                purpose: "generate",
                defaults: {
                  width: 512,
                  height: 512,
                  steps: 20,
                  cfgScale: 7,
                  negativePrompt: "",
                  sampler: "Euler",
                },
                timeout: 30_000,
                generationTimeout: 120_000,
              },
            ],
          },
        },
      }),
    }),);
  },);

  afterEach(() => {
    // State restore for later suites: this file's mock.module registrations
    // are process-global and cannot be unregistered, so the LAST loadConfig
    // wins for everything that runs afterwards. Re-register the gate-free
    // openai config (the state test (7) established before this describe
    // existed) after each routing test.
    mock.module("../config/load", () => ({
      ...realConfigLoad,
      loadConfig: () => ({
        ...structuredClone(createConfigSchema().defaults,),
        generation: {
          ...structuredClone(createConfigSchema().defaults,).generation,
          providers: {
            ...structuredClone(createConfigSchema().defaults,).generation.providers,
            sd: [
              {
                name: "test-openai",
                label: "Test OpenAI",
                baseUrl: "http://127.0.0.1:8080/v1",
                apiFamily: "openai",
                purpose: "generate",
                defaults: {
                  width: 512,
                  height: 512,
                  steps: 20,
                  cfgScale: 7,
                  negativePrompt: "",
                  sampler: "Euler",
                },
                timeout: 30_000,
                generationTimeout: 120_000,
              },
            ],
          },
        },
      }),
    }),);
  },);

  it("knob ON orders the healthy ComfyUI instance ahead of the chain", async () => {
    stubDiscoveryProbesHealthy();
    mock.module("../config/load", () => ({
      ...realConfigLoad,
      loadConfig: () => ({
        ...structuredClone(createConfigSchema().defaults,),
        ...sdThenComfyConfig(true,),
      }),
    }),);

    const { handleImageGeneration: handleRouting, } = await import("./image-gen-route");
    const res = await handleRouting(makeBody(), await migratedDb(), "test-user",);

    expect(res.status,).toBe(200,);
    expect(generateImagesCalls.length,).toBeGreaterThan(0,);
    const [firstConfig,] = generateImagesCalls[0]!;
    if (!(typeof firstConfig === "object" && firstConfig !== null && "name" in firstConfig)) {
      throw new Error("dispatch did not receive a provider config",);
    }

    expect(firstConfig.name,).toBe("test-comfyui",);
  });
},);

// ── Avatar Dogfood slice 1: bindActorAvatar ────────────────────────────────

/** Seed avatar-user (owns avatar-actor) + avatar-other (owns foreign-actor). */
async function seedAvatarFixtures(db: Kysely<DB>,): Promise<void> {
  for (
    const u of [
      { id: "avatar-user", username: "avatar-user", },
      { id: "avatar-other", username: "avatar-other", },
    ] as const
  ) {
    await db.insertInto("users",).values({
      ...u,
      display_name: u.username,
      role: "solo",
      status: "active",
      settings: "{}",
    },).execute();
  }

  await db.insertInto("actors",).values({
    id: "avatar-actor",
    display_name: "Elara Nightwhisper",
    owner_id: "avatar-user",
  },).execute();

  await db.insertInto("actors",).values({
    id: "foreign-actor",
    display_name: "Foreign Character",
    owner_id: "avatar-other",
  },).execute();
}

describeOrSkip("handleImageGeneration — bindActorAvatar (Avatar Dogfood slice 1)", () => {
  beforeEach(() => {
    generateImagesCalls.length = 0;
    bindAvatarCalls.length = 0;
    bindError = null;
  },);

  it("binds persisted images as variants on an owned actor and returns avatarIds", async () => {
    const { db, } = await createTestDb();
    try {
      await seedAvatarFixtures(db,);
      const res = await handleImageGeneration(
        makeBody({ bindActorAvatar: "avatar-actor", },),
        db,
        "avatar-user",
      );

      expect(res.status,).toBe(200,);
      expect(bindAvatarCalls,).toHaveLength(1,);
      expect(bindAvatarCalls[0],).toEqual({ actorId: "avatar-actor", assetIds: ["asset-1",], },);
      const json = await res.json() as { data: Array<{ avatarId: string | null }> };
      expect(json.data[0]?.avatarId,).toBe("avatar-1",);
    } finally {
      await db.destroy();
    }
  });

  it("denies binding onto a foreign actor with 403 BEFORE paying for generation", async () => {
    const { db, } = await createTestDb();
    try {
      await seedAvatarFixtures(db,);
      const res = await handleImageGeneration(
        makeBody({ bindActorAvatar: "foreign-actor", },),
        db,
        "avatar-user",
      );

      expect(res.status,).toBe(403,);
      expect(generateImagesCalls,).toHaveLength(0,);
      expect(bindAvatarCalls,).toHaveLength(0,);
    } finally {
      await db.destroy();
    }
  });

  it("answers 404 for a missing actor without generating", async () => {
    const { db, } = await createTestDb();
    await seedGateUser(db, "avatar-user",);
    try {
      const res = await handleImageGeneration(
        makeBody({ bindActorAvatar: "no-such-actor", },),
        db,
        "avatar-user",
      );

      expect(res.status,).toBe(404,);
      expect(generateImagesCalls,).toHaveLength(0,);
    } finally {
      await db.destroy();
    }
  });

  it("surfaces a binding failure as 500 with no avatar created", async () => {
    const { db, } = await createTestDb();
    try {
      await seedAvatarFixtures(db,);
      bindError = new Error("mid-bind FK failure",);
      const res = await handleImageGeneration(
        makeBody({ bindActorAvatar: "avatar-actor", },),
        db,
        "avatar-user",
      );

      expect(res.status,).toBe(500,);
      const json = await res.json() as { error: string };
      expect(json.error,).toContain("avatar binding failed",);
    } finally {
      bindError = null;
      await db.destroy();
    }
  });

  it("does not bind (and reports avatarId null) without bindActorAvatar", async () => {
    const { db, } = await createTestDb();
    await seedGateUser(db, "test-user",);
    try {
      const res = await handleImageGeneration(makeBody(), db, "test-user",);

      expect(res.status,).toBe(200,);
      expect(bindAvatarCalls,).toHaveLength(0,);
      const json = await res.json() as { data: Array<{ avatarId: string | null }> };
      expect(json.data[0]?.avatarId,).toBeNull();
    } finally {
      await db.destroy();
    }
  });
},);

describeOrSkip("handleImageGeneration — setAsChatBackground", () => {
  beforeEach(() => {
    generateImagesCalls.length = 0;
    persistGeneratedCalls.length = 0;
  },);

  /** Seed a user + a chat owned by that user (passes checkChatAccess). */
  async function seedBgChat(db: Kysely<DB>, userId: string, chatId: string,) {
    await db.insertInto("users",).values({
      id: userId,
      username: userId,
      display_name: "Bg User",
      role: "solo",
      status: "active",
      settings: "{}",
    },).execute();

    await insertChats(db, "BG Chat", userId, { id: chatId, },);
  }

  it("leaves default generation unchanged (no catalog row or assignment)", async () => {
    const { db, } = await createTestDb();
    try {
      await seedBgChat(db, "bg-user", "bg-chat-default",);
      const res = await handleImageGeneration(
        makeBody({ chatId: "bg-chat-default", },),
        db,
        "bg-user",
      );

      expect(res.status,).toBe(200,);
      const backgrounds = await db.selectFrom("chat_backgrounds",).selectAll().execute();
      const assignments = await db.selectFrom("chat_background_assignments",).selectAll().execute();
      expect(backgrounds,).toHaveLength(0,);
      expect(assignments,).toHaveLength(0,);
    } finally {
      await db.destroy();
    }
  });

  it("flag creates a static catalog row + assignment using the first asset", async () => {
    const { db, } = await createTestDb();
    try {
      await seedBgChat(db, "bg-user", "bg-chat-flag",);
      // The mocked persist result is "asset-1"; asset_id has an FK to assets.
      await insertAssets(
        db,
        "bg-user",
        "generated-abc12345.png",
        "image/png",
        AssetType.Image,
        1,
        "/tmp/generated-abc12345.png",
        {
          id: "asset-1",
        },
      );

      const res = await handleImageGeneration(
        makeBody({ chatId: "bg-chat-flag", setAsChatBackground: true, },),
        db,
        "bg-user",
      );

      expect(res.status,).toBe(200,);
      const bg = await db.selectFrom("chat_backgrounds",).selectAll().executeTakeFirst();
      expect(bg,).toMatchObject({
        name: "Generated image asset-1",
        type: "static",
        asset_id: "asset-1",
      },);

      const assignment = await db
        .selectFrom("chat_background_assignments",)
        .selectAll()
        .where("chat_id", "=", "bg-chat-flag",)
        .executeTakeFirst();

      expect(assignment?.background_id,).toBe(bg!.id,);
    } finally {
      await db.destroy();
    }
  });

  it("flag without chatId is a no-op", async () => {
    const { db, } = await createTestDb();
    await seedGateUser(db, "bg-user",);
    try {
      const res = await handleImageGeneration(makeBody({ setAsChatBackground: true, },), db, "bg-user",);

      expect(res.status,).toBe(200,);
      const backgrounds = await db.selectFrom("chat_backgrounds",).selectAll().execute();
      const assignments = await db.selectFrom("chat_background_assignments",).selectAll().execute();
      expect(backgrounds,).toHaveLength(0,);
      expect(assignments,).toHaveLength(0,);
    } finally {
      await db.destroy();
    }
  });
},);

describeOrSkip("handleImageGeneration — prompt length bound", () => {
  it("400s a prompt of 2001 characters with the bound message", async () => {
    const db = await migratedDb();
    await seedGateUser(db, "prompt-bound-image-user",);
    try {
      const res = await handleImageGeneration(
        { prompt: "x".repeat(2_001,), },
        db,
        "prompt-bound-image-user",
      );

      expect(res.status,).toBe(400,);
      const body = (await res.json()) as { error: string };
      expect(body.error,).toBe("prompt must be 1..2000 characters",);
    } finally {
      await db.destroy();
    }
  });

  it("passes a 2000-character prompt past the bound", async () => {
    const db = await migratedDb();
    try {
      // Malformed size is the next gate after the prompt bound: reaching it
      // proves the 2000-character body was accepted by the bound check.
      const res = await handleImageGeneration(
        { prompt: "x".repeat(2_000,), size: "bogus", },
        db,
        "prompt-bound-image-user",
      );

      expect(res.status,).toBe(400,);
      const body = (await res.json()) as { error: string };
      expect(body.error,).toBe(`Invalid size "bogus": expected "WIDTHxHEIGHT"`,);
    } finally {
      await db.destroy();
    }
  });
},);

/**
 * Seed the user + chat rows and register a cancellable active generation.
 * @param db - test database
 * @param ids - owning user and the chat the generation is bound to
 * @returns cancel (fires the route's discard flag) and restore (test cleanup)
 */
async function beginCancelableGeneration(
  db: Kysely<DB>,
  { chatId, userId, }: { chatId: string; userId: string },
) {
  const attemptId = randomUUID();
  const previousGen = activeGenerations.get(attemptId,);
  const previousChat = chatToAttempt.get(chatId,);
  // Only the fields cancelGeneration touches are needed; the cast keeps this
  // route test independent of the full ActiveGeneration fixture.
  const active = {
    attemptId,
    chatId,
    status: GenerationStatus.Streaming,
    abortController: new AbortController(),
    repetitionDetector: { getBufferText: () => "", },
    sideEffectJobs: undefined,
    events: undefined,
  } as unknown as ActiveGeneration;

  await db.insertInto("users",).values({
    id: userId,
    username: userId,
    display_name: "Discard User",
    role: "solo",
    status: "active",
    settings: "{}",
  },).execute();

  await insertChats(db, "Discard Chat", userId, { id: chatId, },);
  activeGenerations.set(attemptId, active,);
  chatToAttempt.set(chatId, attemptId,);

  return {
    cancel: () =>
      cancelGeneration({
        attemptId,
        reason: CancelReason.UserCancel,
        source: CancelSource.User,
        detail: "stop",
      },),
    restore: () => {
      if (previousGen === undefined) { activeGenerations.delete(attemptId,); }
      else { activeGenerations.set(attemptId, previousGen,); }

      if (previousChat === undefined) { chatToAttempt.delete(chatId,); }
      else { chatToAttempt.set(chatId, previousChat,); }
    },
  };
}

describeOrSkip("handleImageGeneration — discard on cancel", () => {
  it("409s without persisting when the chat is cancelled mid-generation", async () => {
    persistGeneratedCalls.length = 0;
    stubDiscoveryProbesHealthy();
    const chatId = randomUUID();
    const userId = "discard-image-user";
    const { db, } = await createTestDb();
    const generation = await beginCancelableGeneration(db, { chatId, userId, },);

    try {
      generateCancel = generation.cancel;

      const res = await handleImageGeneration(makeBody({ chatId, },), db, userId,);
      expect(res.status,).toBe(409,);
      expect(await res.json(),).toEqual({ error: "Generation cancelled", status: 409, },);
      expect(persistGeneratedCalls,).toHaveLength(0,);
    } finally {
      generateCancel = null;
      generation.restore();
      globalThis.fetch = originalFetch;
      await db.destroy();
    }
  });

  it("deletes the persisted asset when the chat is cancelled after persistence", async () => {
    persistGeneratedCalls.length = 0;
    deletedAssetIds.length = 0;
    stubDiscoveryProbesHealthy();
    const chatId = randomUUID();
    const userId = "discard-persist-user";
    const { db, } = await createTestDb();
    const generation = await beginCancelableGeneration(db, { chatId, userId, },);
    persistCancel = generation.cancel;

    try {
      const res = await handleImageGeneration(makeBody({ chatId, },), db, userId,);
      expect(res.status,).toBe(409,);
      expect(persistGeneratedCalls,).toHaveLength(1,);
      expect(deletedAssetIds,).toEqual(["asset-1",],);
    } finally {
      persistCancel = null;
      generation.restore();
      globalThis.fetch = originalFetch;
      await db.destroy();
    }
  });

  it("409s for a message-only request when the resolved chat is cancelled mid-generation", async () => {
    persistGeneratedCalls.length = 0;
    stubDiscoveryProbesHealthy();
    const chatId = randomUUID();
    const userId = "discard-message-user";
    const { db, } = await createTestDb();
    const generation = await beginCancelableGeneration(db, { chatId, userId, },);

    try {
      await insertActors(db, "Message User", { id: "discard-msg-actor", user_id: userId, owner_id: userId, } as never,);
      await insertMessages(db, chatId, "discard-msg-actor", MessageRole.Assistant, "hello", { id: "discard-msg", },);
      generateCancel = generation.cancel;

      // Message-only linkage: no chatId in the body; the route resolves the chat.
      const res = await handleImageGeneration(makeBody({ messageId: "discard-msg", },), db, userId,);
      expect(res.status,).toBe(409,);
      expect(persistGeneratedCalls,).toHaveLength(0,);
    } finally {
      generateCancel = null;
      generation.restore();
      globalThis.fetch = originalFetch;
      await db.destroy();
    }
  });
},);

// ── Stored workflow selection (useCase: image.generate) ─────────────────────────

describeOrSkip("handleImageGeneration — workflow selection", () => {
  beforeEach(() => {
    generateImagesCalls.length = 0;
    workflowResolverCalls.length = 0;
    failoverOptsCalls.length = 0;
    resolvedWorkflowForTests = undefined;
  },);

  afterEach(() => {
    globalThis.fetch = originalFetch;
    resolvedWorkflowForTests = undefined;
  },);

  it("uses the resolved stored workflow when the body omits workflow", async () => {
    stubDiscoveryProbesHealthy();
    resolvedWorkflowForTests = "stored-image-wf";

    const res = await handleImageGeneration(makeBody(), await migratedDb(), "test-user",);

    expect(res.status,).toBe(200,);
    expect(workflowResolverCalls,).toHaveLength(1,);
    expect(workflowResolverCalls[0],).toMatchObject({
      userId: "test-user",
      useCase: "image.generate",
      fallback: undefined,
    },);

    const opts = failoverOptsCalls[0]!;
    expect(opts.workflow,).toBe("stored-image-wf",);
  });

  it("keeps an explicit body workflow and skips the resolver", async () => {
    stubDiscoveryProbesHealthy();
    resolvedWorkflowForTests = "stored-image-wf";

    await handleImageGeneration(
      makeBody({ workflow: "explicit-image-wf", },),
      await migratedDb(),
      "test-user",
    );

    expect(workflowResolverCalls,).toHaveLength(0,);
    const opts = failoverOptsCalls[0]!;
    expect(opts.workflow,).toBe("explicit-image-wf",);
  });

  it("passes the resolver result through when nothing is stored", async () => {
    stubDiscoveryProbesHealthy();

    await handleImageGeneration(makeBody(), await migratedDb(), "test-user",);

    expect(workflowResolverCalls,).toHaveLength(1,);
    const opts = failoverOptsCalls[0]!;
    expect(opts.workflow,).toBeUndefined();
  });

  it("rejects an explicit workflow outside the known image workflows with 400", async () => {
    stubDiscoveryProbesHealthy();

    const res = await handleImageGeneration(
      makeBody({ workflow: "unknown-image-wf", },),
      await migratedDb(),
      "test-user",
    );

    expect(res.status,).toBe(400,);
    expect(failoverOptsCalls,).toHaveLength(0,);
  });

  it("rejects an inline workflow graph object with 400", async () => {
    const res = await handleImageGeneration(
      makeBody({ workflow: { "1": { class_type: "KSampler", }, } as unknown as string, },),
      await migratedDb(),
      "test-user",
    );

    expect(res.status,).toBe(400,);
    expect(failoverOptsCalls,).toHaveLength(0,);
  });
},);

describeOrSkip("handleImageGeneration — honkbox job dispatch", () => {
  beforeEach(() => {
    honkboxCalls.length = 0;
    generateImagesCalls.length = 0;
    failoverOptsCalls.length = 0;
    persistGeneratedCalls.length = 0;
    honkboxTargetForTests = {
      endpoint: { baseUrl: "http://127.0.0.1:9010/v1", },
      probe: { ok: true, supported: true, },
    } as unknown as Awaited<ReturnType<typeof realHonkboxDispatch.honkboxImageTarget>>;
  },);

  afterEach(() => {
    honkboxTargetForTests = undefined;
    globalThis.fetch = originalFetch;
  },);

  it("uses one honkbox job when no local sd provider is configured", async () => {
    // Earlier no-provider cases remock config/load process-globally; this
    // test owns its own import with no local sd provider.
    mock.module("../config/load", () => ({
      ...realConfigLoad,
      loadConfig: () => ({
        ...structuredClone(createConfigSchema().defaults,),
        ...defaultConfig,
        generation: { providers: { sd: [], }, },
      }),
    }),);

    const { handleImageGeneration: handleHonkbox, } = await import("./image-gen-route");
    const res = await handleHonkbox(makeBody(), await migratedDb(), "test-user",);

    expect(res.status,).toBe(200,);
    expect(generateImagesCalls,).toHaveLength(0,);
    expect(honkboxCalls,).toHaveLength(1,);
    expect(persistGeneratedCalls,).toHaveLength(0,);
    const body = (await res.json()) as { data: Array<{ id: string }> };
    expect(body.data[0]?.id,).toBe("asset-1",);
  });

  it("refuses a foreign messageId without chatId before any dispatch", async () => {
    const { db, } = await createTestDb();
    try {
      await db.insertInto("users",).values({
        id: "foreign-user",
        username: "foreign-user",
        display_name: "Foreign User",
        role: "solo",
        status: "active",
        settings: "{}",
      },).execute();

      await insertActors(db, "Foreign User", {
        id: "foreign-actor",
        user_id: "foreign-user",
        owner_id: "foreign-user",
      } as never,);

      await insertChats(db, "Foreign chat", "foreign-user", { id: "foreign-chat", } as never,);
      await insertMessages(db, "foreign-chat", "foreign-actor", MessageRole.Assistant, "private", {
        id: "foreign-msg",
      },);

      const res = await handleImageGeneration(
        makeBody({ messageId: "foreign-msg", },),
        db,
        "test-user",
      );

      expect(res.status,).toBeGreaterThanOrEqual(400,);
      expect(res.status,).toBeLessThan(500,);
      expect(honkboxCalls,).toHaveLength(0,);
      expect(generateImagesCalls,).toHaveLength(0,);
      expect(persistGeneratedCalls,).toHaveLength(0,);
    } finally {
      await db.destroy();
    }
  });

  beforeEach(() => {
    auxCalls.length = 0;
    auxResultForTests = { content: "drafted prompt", };
    generateImagesCalls.length = 0;
  },);

  it("returns a drafted prompt for admission instead of generating", async () => {
    const db = await migratedDb();
    try {
      const userId = await insertUsers(db, "draft-user", "Draft User",);
      const charId = await insertActors(db, "Iria", { description: "an elf ranger", },);
      const chatId = await insertChats(db, "Tavern", userId,);
      const messageId = await insertMessages(db, chatId, charId, MessageRole.Assistant, "The door creaks open.", {
        created_at: "2026-01-01T00:00:01Z",
      },);

      const res = await handleImageGeneration({ chatId, messageId, }, db, userId,);

      expect(res.status,).toBe(200,);
      const json = (await res.json()) as {
        requiresConfirmation?: boolean;
        draft?: { prompt?: string; mode?: string; detail?: string; profileId?: string };
      };

      expect(json.requiresConfirmation,).toBe(true,);
      expect(json.draft?.prompt,).toBe("drafted prompt",);
      expect(json.draft?.mode,).toBe("last",);
      expect(json.draft?.detail,).toBe("balanced",);
      expect(json.draft?.profileId,).toBeTruthy();
      expect(generateImagesCalls,).toHaveLength(0,);
      expect(auxCalls,).toHaveLength(1,);
      expect(auxCalls[0]![0]!.role,).toBe("system",);
      expect(auxCalls[0]![1]!.content,).toContain("The door creaks open.",);
    } finally {
      await db.destroy();
    }
  });

  it("returns 422 without generating when the drafting model is unavailable", async () => {
    auxResultForTests = null;
    const db = await migratedDb();
    try {
      const userId = await insertUsers(db, "draft-user", "Draft User",);
      const chatId = await insertChats(db, "Quiet room", userId,);

      const res = await handleImageGeneration({ chatId, }, db, userId,);

      expect(res.status,).toBe(422,);
      const json = (await res.json()) as { error?: string };
      expect(json.error,).toBe("image_prompt_draft_unavailable",);
      expect(generateImagesCalls,).toHaveLength(0,);
    } finally {
      await db.destroy();
    }
  });

  it("deletes the ingested asset when the job is cancelled after ingest", async () => {
    deletedAssetIds.length = 0;
    mock.module("../config/load", () => ({
      ...realConfigLoad,
      loadConfig: () => ({
        ...structuredClone(createConfigSchema().defaults,),
        ...defaultConfig,
        generation: { providers: { sd: [], }, },
      }),
    }),);

    const { handleImageGeneration: handleHonkbox, } = await import("./image-gen-route");
    const chatId = randomUUID();
    const userId = "discard-honkbox-user";
    const { db, } = await createTestDb();
    const generation = await beginCancelableGeneration(db, { chatId, userId, },);
    honkboxCancel = generation.cancel;

    try {
      const res = await handleHonkbox(makeBody({ chatId, },), db, userId,);
      expect(res.status,).toBe(409,);
      expect(honkboxCalls,).toHaveLength(1,);
      expect(deletedAssetIds,).toEqual(["asset-1",],);
    } finally {
      honkboxCancel = null;
      generation.restore();
      globalThis.fetch = originalFetch;
      await db.destroy();
    }
  });
},);

describeOrSkip("probeImageProviders — auto-start dispatch candidates", () => {
  const explicitProvider = (overrides: Record<string, unknown>,) => ({
    name: "explicit",
    label: "Explicit",
    baseUrl: "http://127.0.0.1:8188",
    apiFamily: "comfyui",
    purpose: "generate",
    defaults: { width: 512, height: 512, steps: 20, cfgScale: 7, sampler: "euler", },
    timeout: 30_000,
    generationTimeout: 120_000,
    ...overrides,
  });

  it("materializes an autoStart-only ComfyUI deployment as a comfyui candidate", async () => {
    const { db, } = await createTestDb();
    try {
      const config = {
        generation: {
          providers: { sd: [], },
          autoStart: { comfyui: { enabled: true, binary: "python", args: ["main.py",], }, },
        },
      } as unknown as Config;

      const { sd, } = await probeImageProviders(db, config,);
      expect(sd.map((p,) => p.name),).toEqual([AUTO_START_COMFYUI_NAME,],);
      expect(sd[0],).toMatchObject({
        apiFamily: "comfyui",
        baseUrl: "http://127.0.0.1:8188",
        purpose: "both",
        timeout: 30_000,
        generationTimeout: 120_000,
      },);

      expect(sd[0]!.apiKey,).toBeUndefined();
    } finally {
      await db.destroy();
    }
  });

  it("materializes an autoStart-only sd.cpp deployment with the default port", async () => {
    const { db, } = await createTestDb();
    try {
      const config = {
        generation: {
          providers: { sd: [], },
          autoStart: {
            sdCpp: { enabled: true, port: 9010, modelType: "checkpoint", modelPath: "/m", },
          },
        },
      } as unknown as Config;

      const { sd, } = await probeImageProviders(db, config,);
      expect(sd.map((p,) => p.name),).toEqual([AUTO_START_SDCPP_NAME,],);
      expect(sd[0],).toMatchObject({
        apiFamily: "sdcpp",
        baseUrl: "http://127.0.0.1:9010",
        purpose: "both",
      },);
    } finally {
      await db.destroy();
    }
  });

  it("appends both auto-start candidates when both are enabled", async () => {
    const { db, } = await createTestDb();
    try {
      const config = {
        generation: {
          providers: { sd: [], },
          autoStart: {
            comfyui: { enabled: true, binary: "python", args: [], baseUrl: "http://127.0.0.1:9777", },
            sdCpp: { enabled: true, port: 9123, modelType: "checkpoint", modelPath: "/m", },
          },
        },
      } as unknown as Config;

      const { sd, } = await probeImageProviders(db, config,);
      expect(sd.map((p,) => p.name),).toEqual([AUTO_START_COMFYUI_NAME, AUTO_START_SDCPP_NAME,],);
      expect(sd.map((p,) => p.baseUrl),).toEqual([
        "http://127.0.0.1:9777",
        "http://127.0.0.1:9123",
      ],);
    } finally {
      await db.destroy();
    }
  });

  it("lets an explicit config provider at the normalized URL win with no duplicate", async () => {
    const { db, } = await createTestDb();
    try {
      const config = {
        generation: {
          providers: { sd: [explicitProvider({ name: "local-comfy", baseUrl: "http://127.0.0.1:8188/", },),], },
          autoStart: {
            comfyui: { enabled: true, binary: "python", args: [], baseUrl: "http://127.0.0.1:8188", },
          },
        },
      } as unknown as Config;

      const { sd, } = await probeImageProviders(db, config,);
      expect(sd.map((p,) => p.name),).toEqual(["local-comfy",],);
    } finally {
      await db.destroy();
    }
  });

  it("lets a stored setup at the normalized URL win with no duplicate", async () => {
    const { db, } = await createTestDb();
    try {
      await saveComfyUISetup(db, { name: "stored-comfy", baseUrl: "http://127.0.0.1:8188/", },);
      const config = {
        generation: {
          providers: { sd: [], },
          autoStart: {
            comfyui: { enabled: true, binary: "python", args: [], baseUrl: "http://127.0.0.1:8188", },
          },
        },
      } as unknown as Config;

      const { sd, } = await probeImageProviders(db, config,);
      expect(sd.map((p,) => p.name),).toEqual(["stored-comfy",],);
    } finally {
      await db.destroy();
    }
  });

  it("lets an explicit provider with the dispatch name win at another URL", async () => {
    const { db, } = await createTestDb();
    try {
      const config = {
        generation: {
          providers: {
            sd: [explicitProvider({ name: AUTO_START_COMFYUI_NAME, baseUrl: "http://127.0.0.1:9999", },),],
          },
          autoStart: {
            comfyui: { enabled: true, binary: "python", args: [], baseUrl: "http://127.0.0.1:8188", },
          },
        },
      } as unknown as Config;

      const { sd, } = await probeImageProviders(db, config,);
      expect(sd.map((p,) => p.name),).toEqual([AUTO_START_COMFYUI_NAME,],);
      expect(sd.map((p,) => p.baseUrl),).toEqual(["http://127.0.0.1:9999",],);
    } finally {
      await db.destroy();
    }
  });

  it("adds no candidate when autoStart is disabled", async () => {
    const { db, } = await createTestDb();
    try {
      const config = {
        generation: {
          providers: { sd: [], },
          autoStart: {
            comfyui: { enabled: false, binary: "python", args: [], },
            sdCpp: { enabled: false, port: 9010, modelType: "checkpoint", modelPath: "/m", },
          },
        },
      } as unknown as Config;

      const { sd, } = await probeImageProviders(db, config,);
      expect(sd,).toEqual([],);
    } finally {
      await db.destroy();
    }
  });

  it("dispatches an autoStart-only sd.cpp request instead of returning 501", async () => {
    mock.module("../config/load", () => ({
      ...realConfigLoad,
      loadConfig: () => ({
        ...structuredClone(createConfigSchema().defaults,),
        ...defaultConfig,
        generation: {
          providers: { sd: [], },
          autoStart: {
            sdCpp: { enabled: true, port: 9010, modelType: "checkpoint", modelPath: "/m", },
          },
        },
      }),
    }),);

    const { handleImageGeneration: handleAutoStart, } = await import("./image-gen-route");
    stubDiscoveryProbesHealthy();
    generateImagesCalls.length = 0;
    const res = await handleAutoStart(makeBody(), await migratedDb(), "test-user",);

    expect(res.status,).not.toBe(501,);
    expect(res.status,).toBe(200,);
    expect(generateImagesCalls.length,).toBeGreaterThan(0,);
  });
},);
