// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  type AdminLlamaServerState,
  createAdminLlamaServer,
  type LlamaServerStatus,
  normalizeStatus,
} from "./admin-llama-server";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock; showToast?: (...args: unknown[]) => void };
const originalFetch = g.apiFetch;
const originalToast = g.showToast;

const STATUS: LlamaServerStatus = {
  config: { enabled: true, port: 9011, modelPath: null, routerMode: true, },
  binary: {
    path: "/opt/llama-server",
    ok: true,
    version: "version: 1234 (abcdef0)",
    devices: ["CUDA0: Test GPU",],
    presets: ["org/model:Q4_K_M",],
    detail: "",
  },
  router: {
    baseUrl: "http://127.0.0.1:9011/v1",
    ok: true,
    role: "router",
    buildInfo: "b2134-abcdef0",
    models: [{
      id: "org/model:Q4_K_M",
      source: "cache",
      status: "unloaded",
      contextLength: 8192,
      ownedBy: "llamacpp",
    },],
    reason: null,
    detail: "",
    httpStatus: null,
  },
};

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let state: AdminLlamaServerState;

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  g.showToast = () => {};
  state = createAdminLlamaServer();
},);

afterEach(() => {
  g.apiFetch = originalFetch;
  g.showToast = originalToast;
},);

test("loadStatus stores contracted fields from the llama-server status endpoint", async () => {
  handler = async () => Response.json(STATUS,);

  await state.loadStatus();

  expect(state.status,).toEqual(STATUS,);
  expect(state.loading,).toBe(false,);
  expect(state.error,).toBe("",);
  expect(calls[0]?.url,).toBe("/api/v1/admin/llama-server/status",);
});

test("loadStatus drops malformed model entries and coerces malformed fields", async () => {
  handler = async () =>
    Response.json({
      config: { enabled: "yes", port: "9011", modelPath: 5, routerMode: false, },
      binary: { path: "/bin/llama", ok: 1, version: 42, devices: ["CUDA0", "", 7,], presets: "nope", detail: 9, },
      router: {
        baseUrl: "http://127.0.0.1:9011/v1",
        ok: true,
        role: 7,
        buildInfo: "",
        httpStatus: "500",
        models: [
          {
            id: "org/model:Q4_K_M",
            source: "cache",
            status: "unloaded",
            contextLength: 8192,
            ownedBy: "llamacpp",
            architecture: { inputModalities: ["text",], },
          },
          { id: "", source: "cache", },
          { source: "cache", },
          "nope",
          { id: "solo", contextLength: "bad", },
        ],
      },
    },);

  await state.loadStatus();

  expect(state.status.config,).toEqual({ enabled: false, port: null, modelPath: null, routerMode: false, },);
  expect(state.status.binary,).toEqual({
    path: "/bin/llama",
    ok: false,
    version: null,
    devices: ["CUDA0",],
    presets: [],
    detail: "",
  },);

  expect(state.status.router.models,).toEqual([
    { id: "org/model:Q4_K_M", source: "cache", status: "unloaded", contextLength: 8192, ownedBy: "llamacpp", },
    { id: "solo", source: null, status: null, contextLength: null, ownedBy: null, },
  ],);

  expect(state.status.router.role,).toBeNull();
  expect(state.status.router.buildInfo,).toBeNull();
  expect(state.status.router.httpStatus,).toBeNull();
});

test("normalizeStatus defaults a malformed payload to an empty router-mode snapshot", () => {
  expect(normalizeStatus(null,),).toEqual({
    config: { enabled: false, port: null, modelPath: null, routerMode: true, },
    binary: { path: null, ok: false, version: null, devices: [], presets: [], detail: "", },
    router: {
      baseUrl: "",
      ok: false,
      role: null,
      buildInfo: null,
      models: [],
      reason: null,
      detail: "",
      httpStatus: null,
    },
  },);
});

test("loadStatus surfaces the server error", async () => {
  handler = async () => {
    throw Object.assign(new Error("permission denied",), {
      status: 403,
      body: { message: "permission denied", },
    },);
  };

  await state.loadStatus();

  expect(state.error,).toBe("permission denied",);
  expect(state.loading,).toBe(false,);
});
