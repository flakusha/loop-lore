// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  type AdminHonkboxState,
  createAdminHonkbox,
  HONKBOX_DOWNLOADS_URL,
  HONKBOX_FIT_URL,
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

test("loadModels projects inventory rows and fit/download summaries", async () => {
  handler = async (url,) =>
    url === HONKBOX_MODELS_URL
      ? Response.json({
        ok: true,
        state: "ok",
        data: { data: [{ id: "qwen", slug: "qwen", kind: "llm", }, { slug: "no-id", },], },
      },)
      : url === HONKBOX_FIT_URL
      ? Response.json({ ok: true, state: "ok", data: { score: 9, verdict: "fits", }, },)
      : Response.json({ ok: true, state: "ok", data: [{}, {}, {},], },);

  await state.loadModels();

  expect(urls,).toEqual([HONKBOX_MODELS_URL, HONKBOX_FIT_URL, HONKBOX_DOWNLOADS_URL,],);
  expect(state.modelState,).toBe("ok",);
  expect(state.modelsError,).toBe("",);
  expect(state.models,).toEqual([{ id: "qwen", slug: "qwen", kind: "llm", },],);
  expect(state.fitSummary,).toBe("score, verdict",);
  expect(state.downloadsSummary,).toBe("3 entries",);
  expect(state.modelsLoading,).toBe(false,);
});

test("loadModels keeps the explicit unavailable state distinct from error", async () => {
  handler = async () => Response.json({ ok: false, state: "unavailable", data: null, },);

  await state.loadModels();

  expect(state.modelState,).toBe("unavailable",);
  expect(state.models,).toEqual([],);
  expect(state.fitSummary,).toBe("",);
  expect(state.downloadsSummary,).toBe("",);
  expect(state.modelsError,).toBe("",);
});

test("loadModels surfaces an HTTP error in its own channel", async () => {
  handler = async () => new Response(JSON.stringify({ message: "admin required", },), { status: 403, },);

  await state.loadModels();

  expect(state.modelState,).toBe("error",);
  expect(state.modelsError,).toBe("admin required",);
  expect(state.modelsLoading,).toBe(false,);
});
