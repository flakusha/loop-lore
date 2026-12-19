// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  type AdminHonkboxState,
  createAdminHonkbox,
  HONKBOX_CATALOG_DETAIL_URL,
  HONKBOX_CATALOG_PROVENANCE_REFRESH_URL,
  HONKBOX_CATALOG_SEARCH_URL,
  HONKBOX_DOWNLOAD_VERIFY_URL,
  HONKBOX_DOWNLOADS_URL,
  HONKBOX_FIT_URL,
  HONKBOX_MODEL_URL,
  HONKBOX_MODELS_REFRESH_URL,
  HONKBOX_MODELS_URL,
  HONKBOX_STATUS_URL,
  type HonkboxStatus,
} from "./admin-honkbox";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock };
const originalFetch = g.apiFetch;

/** Full served status, including the `meta` field the server adds. */
const AVAILABLE: HonkboxStatus & { meta?: unknown } = {
  configured: true,
  state: "available",
  availability: true,
  reason: null,
  gpuSlots: 2,
  queueWaitSecs: 45,
  retryAfterSecs: 5,
  jobsEnabled: true,
  eventsEnabled: true,
  toolsEnabled: true,
  scopesEnabled: true,
  scopeConsumers: ["HONKBOX_READ_KEY",],
  externalTools: [{ id: "blender", available: true, }, { id: "ffmpeg", available: false, },],
  cached: true,
  capabilities: {
    features: { vision: true, lora: false, },
    writeFormats: [],
    outputCompression: { min: 0, max: 0, appliesTo: "", bodyBytes: 0, },
    queueKinds: [],
    recognition: null,
  },
  live: {
    queue: { live: true, reason: null, gpuSlots: 2, queued: 3, queueWaitSecs: 45, jobs: [], perKind: [], },
    warnings: { live: true, reason: null, warnings: [], },
    memory: { live: true, reason: null, residentSlugs: ["qwen",], gpuSlotBusy: false, prefixCount: 1, },
  },
  meta: { version: 1, },
};

let urls: string[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let state: AdminHonkboxState;

beforeEach(() => {
  urls = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url: string, opts?: RequestInit,) => {
    urls.push(url,);
    return handler(url, opts,);
  };

  state = createAdminHonkbox();
},);

afterEach(() => {
  g.apiFetch = originalFetch;
},);

test("loadStatus projects the contracted status fields", async () => {
  handler = async () => Response.json(AVAILABLE,);

  await state.init();

  expect(urls,).toEqual([HONKBOX_STATUS_URL,],);
  expect(state.error,).toBe("",);
  expect(state.status.configured,).toBe(true,);
  expect(state.status.state,).toBe("available",);
  expect(state.status.availability,).toBe(true,);
  expect(state.status.gpuSlots,).toBe(2,);
  expect(state.status.queueWaitSecs,).toBe(45,);
  expect(state.status.retryAfterSecs,).toBe(5,);
  expect(state.status.jobsEnabled,).toBe(true,);
  expect(state.status.scopesEnabled,).toBe(true,);
  expect(state.status.scopeConsumers,).toEqual(["HONKBOX_READ_KEY",],);
  expect(state.status.externalTools,).toEqual([
    { id: "blender", available: true, },
    { id: "ffmpeg", available: false, },
  ],);

  expect(state.status.live.queue.live,).toBe(true,);
  expect(state.status.live.queue.queued,).toBe(3,);
  expect(state.status.live.memory.residentSlugs,).toEqual(["qwen",],);

  expect(state.loading,).toBe(false,);
});

test("loadStatus keeps the explicit unavailable state from the server", async () => {
  handler = async () =>
    Response.json({
      configured: true,
      state: "unavailable",
      availability: false,
      reason: "unreachable",
      gpuSlots: null,
      queueWaitSecs: null,
      retryAfterSecs: null,
      externalTools: [],
    },);

  await state.loadStatus();

  expect(state.status.state,).toBe("unavailable",);
  expect(state.status.availability,).toBe(false,);
  expect(state.status.reason,).toBe("unreachable",);
  expect(state.status.gpuSlots,).toBeNull();
  expect(state.error,).toBe("",);
});

test("loadStatus surfaces an HTTP error without marking honkbox available", async () => {
  handler = async () => new Response(JSON.stringify({ message: "admin required", },), { status: 403, },);

  await state.loadStatus();

  expect(state.error,).toBe("admin required",);
  expect(state.status.state,).toBe("unavailable",);
  expect(state.status.availability,).toBe(false,);
  expect(state.loading,).toBe(false,);
});

test("loadStatus fails closed on a malformed response", async () => {
  handler = async () =>
    Response.json({
      configured: true,
      state: "healthy",
      gpuSlots: "many",
      scopeConsumers: "HONKBOX_READ_KEY",
      externalTools: [null,],
    },);

  await state.loadStatus();

  expect(state.status.state,).toBe("unavailable",);
  expect(state.status.configured,).toBe(true,);
  expect(state.status.gpuSlots,).toBeNull();
  expect(state.status.scopesEnabled,).toBe(false,);
  expect(state.status.scopeConsumers,).toEqual([],);
  expect(state.status.externalTools,).toEqual([],);
});

test("loadStatus projects the advertised capability surface", async () => {
  handler = async () =>
    Response.json({
      ...AVAILABLE,
      capabilities: {
        features: { vision: true, lora: false, mesh: true, },
        writeFormats: [{ format: "png", compression: false, }, { format: "webp", compression: true, },],
        outputCompression: { min: 50, max: 95, appliesTo: "webp", bodyBytes: 1048576, },
        queueKinds: [{ kind: "image", queueCap: 4, ttlSecs: 900, },],
        recognition: { barcode: true, ocr: false, },
      },
    },);

  await state.loadStatus();

  expect(state.status.capabilities.features,).toEqual({ vision: true, lora: false, mesh: true, },);
  expect(state.status.capabilities.writeFormats,).toEqual([
    { format: "png", compression: false, },
    { format: "webp", compression: true, },
  ],);

  expect(state.status.capabilities.outputCompression,).toEqual({
    min: 50,
    max: 95,
    appliesTo: "webp",
    bodyBytes: 1048576,
  },);

  expect(state.status.capabilities.queueKinds,).toEqual([{ kind: "image", queueCap: 4, ttlSecs: 900, },],);
  expect(state.status.capabilities.recognition,).toEqual({ barcode: true, ocr: false, },);
});

test("loadStatus reads a missing or malformed capability surface as empty", async () => {
  handler = async () =>
    Response.json({
      configured: true,
      state: "available",
      availability: true,
      capabilities: {
        features: "vision",
        writeFormats: "png",
        outputCompression: 7,
        queueKinds: null,
        recognition: "barcode",
      },
    },);

  await state.loadStatus();

  expect(state.status.capabilities.features,).toEqual({},);
  expect(state.status.capabilities.writeFormats,).toEqual([],);
  expect(state.status.capabilities.outputCompression,).toEqual({
    min: 0,
    max: 0,
    appliesTo: "",
    bodyBytes: 0,
  },);

  expect(state.status.capabilities.queueKinds,).toEqual([],);
  expect(state.status.capabilities.recognition,).toBeNull();
});

test("loadModels projects inventory, fit and download rows", async () => {
  handler = async (url,) =>
    url === HONKBOX_MODELS_URL
      ? Response.json({
        ok: true,
        state: "ok",
        data: { data: [{ id: "qwen", slug: "qwen", kind: "llm", }, { slug: "no-id", },], },
      },)
      : url === HONKBOX_FIT_URL
      ? Response.json({
        ok: true,
        state: "ok",
        data: {
          models: [{ slug: "qwen", fit_level: "good", run_mode: "gpu", required_bytes: 100, available_bytes: null, },],
        },
      },)
      : Response.json({ ok: true, state: "ok", data: [{ id: "dl1", state: "done", kind: "llm", },], },);

  await state.loadModels();

  expect(urls,).toEqual([HONKBOX_MODELS_URL, HONKBOX_FIT_URL, HONKBOX_DOWNLOADS_URL,],);
  expect(state.modelState,).toBe("ok",);
  expect(state.modelsError,).toBe("",);
  expect(state.models,).toEqual([{ id: "qwen", slug: "qwen", kind: "llm", },],);
  // available_bytes null stays null (unknown), never coerced to 0.
  expect(state.fitRows,).toEqual([{
    slug: "qwen",
    fitLevel: "good",
    runMode: "gpu",
    requiredBytes: 100,
    availableBytes: null,
  },],);

  expect(state.downloads,).toEqual([{ id: "dl1", state: "done", kind: "llm", },],);
  expect(state.modelsLoading,).toBe(false,);
});

test("loadModels keeps the explicit unavailable state distinct from error", async () => {
  handler = async () => Response.json({ ok: false, state: "unavailable", data: null, },);

  await state.loadModels();

  expect(state.modelState,).toBe("unavailable",);
  expect(state.models,).toEqual([],);
  expect(state.fitRows,).toEqual([],);
  expect(state.downloads,).toEqual([],);
  expect(state.modelsError,).toBe("",);
});

test("loadModels surfaces an HTTP error in its own channel", async () => {
  handler = async () => new Response(JSON.stringify({ message: "admin required", },), { status: 403, },);

  await state.loadModels();

  expect(state.modelState,).toBe("error",);
  expect(state.modelsError,).toBe("admin required",);
  expect(state.modelsLoading,).toBe(false,);
});

test("searchCatalog and loadCatalogDetail project hits and files", async () => {
  handler = async (url,) =>
    url.startsWith(HONKBOX_CATALOG_SEARCH_URL,)
      ? Response.json({
        ok: true,
        state: "ok",
        data: { results: [{ source: "hf", model_id: "owner/model", files: [{ path: "m.gguf", },], },], },
      },)
      : Response.json({
        ok: true,
        state: "ok",
        data: { model_id: "owner/model", files: [{ path: "m.gguf", sha256: "abc", },], },
      },);

  state.catalogQuery = "model";
  state.catalogSource = "hf";
  await state.searchCatalog();
  expect(urls[0],).toBe(`${HONKBOX_CATALOG_SEARCH_URL}?q=model&source=hf`,);
  expect(state.catalogResults,).toEqual([{ source: "hf", modelId: "owner/model", fileCount: 1, },],);

  await state.loadCatalogDetail("hf", "owner/model",);
  expect(urls[1],).toBe(`${HONKBOX_CATALOG_DETAIL_URL}/hf/owner/model`,);
  expect(state.catalogDetail,).toEqual({
    modelId: "owner/model",
    license: null,
    gated: false,
    files: [{ path: "m.gguf", sha256: "abc", },],
  },);
});

test("submitPlan posts a dry run and projects the plan; verify posts kind/path", async () => {
  const bodies: string[] = [];
  handler = async (url, opts,) => {
    bodies.push(String(opts?.body ?? "",),);
    return url === HONKBOX_DOWNLOAD_VERIFY_URL
      ? Response.json({ ok: true, state: "ok", data: { state: "ok", sha256: "def", bytes: 42, }, },)
      : Response.json({
        ok: true,
        state: "ok",
        data: { provider: "hf", files: [{ path: "m.gguf", bytes: 42, },], notes: ["note",], },
      },);
  };

  state.planKind = "llm";
  state.planRepo = "owner/model";
  state.planFile = "m.gguf";
  await state.submitPlan();
  expect(JSON.parse(bodies[0] ?? "{}",),).toEqual({
    kind: "llm",
    repo: "owner/model",
    file: "m.gguf",
    dryRun: true,
  },);

  expect(state.plan,).toEqual({
    provider: "hf",
    files: [{ path: "m.gguf", bytes: 42, },],
    notes: ["note",],
  },);

  state.verifyKind = "llm";
  state.verifyPath = "m.gguf";
  await state.verifyDownload();
  expect(JSON.parse(bodies[1] ?? "{}",),).toEqual({ kind: "llm", path: "m.gguf", },);
  expect(state.verifyResult,).toEqual({ state: "ok", sha256: "def", bytes: 42, },);
});

test("createDownload posts the tree-plan fields and appends the accepted row", async () => {
  const bodies: string[] = [];
  handler = async (_url, opts,) => {
    bodies.push(String(opts?.body ?? "",),);
    return Response.json({ ok: true, state: "ok", data: { id: "dl2", state: "queued", }, },);
  };

  state.planKind = "llm";
  state.planRepo = "owner/model";
  state.planFile = "m.gguf";
  state.planProvider = "hf";
  state.planAllowPatterns = "*.gguf, *.json";
  state.planIgnorePatterns = "*.tmp";
  state.planDestinationRoot = "sub";
  state.planTokenEnv = "HF_TOKEN";
  await state.createDownload();

  expect(urls,).toEqual([HONKBOX_DOWNLOADS_URL,],);
  expect(JSON.parse(bodies[0] ?? "{}",),).toEqual({
    kind: "llm",
    repo: "owner/model",
    file: "m.gguf",
    provider: "hf",
    allowPatterns: ["*.gguf", "*.json",],
    ignorePatterns: ["*.tmp",],
    destinationRoot: "sub",
    tokenEnv: "HF_TOKEN",
  },);

  expect(state.createdDownload,).toEqual({ id: "dl2", state: "queued", },);
  expect(state.downloads,).toEqual([{ id: "dl2", state: "queued", kind: "llm", },],);
  expect(state.createError,).toBe("",);
});

test("createDownload refuses a gated model until acknowledged", async () => {
  handler = async (url,) =>
    url.startsWith(HONKBOX_CATALOG_DETAIL_URL,)
      ? Response.json({
        ok: true,
        state: "ok",
        data: { model_id: "owner/model", license: "apache-2.0", gated: true, files: [], },
      },)
      : Response.json({ ok: true, state: "ok", data: { id: "dl1", state: "queued", }, },);

  await state.loadCatalogDetail("hf", "owner/model",);
  expect(state.catalogDetail?.gated,).toBe(true,);
  expect(state.catalogDetail?.license,).toBe("apache-2.0",);
  expect(state.licenseAck,).toBe(false,);

  await state.createDownload();
  expect(state.createError,).not.toBe("",);
  expect(urls,).toEqual([`${HONKBOX_CATALOG_DETAIL_URL}/hf/owner/model`,],);

  state.licenseAck = true;
  await state.createDownload();
  expect(urls.length,).toBe(2,);
  expect(state.createdDownload,).toEqual({ id: "dl1", state: "queued", },);
});

test("cancelDownload removes the row and surfaces a failed cancel", async () => {
  state.downloads = [{ id: "dl1", state: "running", kind: "llm", },];
  handler = async () => new Response(null, { status: 204, },);

  await state.cancelDownload("dl1",);
  expect(urls,).toEqual([`${HONKBOX_DOWNLOADS_URL}/dl1`,],);
  expect(state.downloads,).toEqual([],);
  expect(state.cancelError,).toBe("",);

  state.downloads = [{ id: "dl2", state: "running", kind: "llm", },];
  handler = async () => new Response(JSON.stringify({ message: "missing", },), { status: 404, },);
  await state.cancelDownload("dl2",);
  expect(state.cancelError,).toBe("missing",);
  expect(state.downloads,).toEqual([{ id: "dl2", state: "running", kind: "llm", },],);
});

test("refreshModels rescans then reloads the model reads", async () => {
  handler = async (url,) =>
    url === HONKBOX_MODELS_REFRESH_URL
      ? Response.json({ ok: true, state: "ok", data: null, },)
      : Response.json({ ok: true, state: "ok", data: { data: [], }, },);

  await state.refreshModels();

  expect(urls,).toEqual([
    HONKBOX_MODELS_REFRESH_URL,
    HONKBOX_MODELS_URL,
    HONKBOX_FIT_URL,
    HONKBOX_DOWNLOADS_URL,
  ],);
});

test("lifecycle writes hit the admin routes and hide on an unavailable reply", async () => {
  const originalConfirm = globalThis.confirm;
  globalThis.confirm = () => true;
  try {
    handler = async (url,) =>
      url === HONKBOX_CATALOG_PROVENANCE_REFRESH_URL
        ? Response.json({ ok: false, state: "unavailable", data: null, },)
        : Response.json({ ok: true, state: "ok", data: null, },);

    await state.refreshProvenance();
    expect(urls,).toEqual([HONKBOX_CATALOG_PROVENANCE_REFRESH_URL,],);
    expect(state.capabilityOn("provenanceRefresh",),).toBe(false,);

    state.models = [{ id: "qwen", slug: "qwen", kind: "llm", },];
    await state.unloadModel("qwen",);
    await state.deleteModel("qwen",);
    expect(urls,).toEqual([
      HONKBOX_CATALOG_PROVENANCE_REFRESH_URL,
      `${HONKBOX_MODEL_URL}/qwen/unload`,
      `${HONKBOX_MODEL_URL}/qwen`,
    ],);

    expect(state.models,).toEqual([],);
  } finally {
    globalThis.confirm = originalConfirm;
  }
});

test("capabilityOn reads an advertised lifecycle flag and defaults to on", () => {
  state.status.capabilities.features = { modelUnload: false, };
  expect(state.capabilityOn("unload",),).toBe(false,);
  expect(state.capabilityOn("delete",),).toBe(true,);
});
