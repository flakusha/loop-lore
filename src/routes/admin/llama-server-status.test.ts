// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Admin llama-server status tests use injected discovery seams — no process or network. */

import { expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Config, } from "../../config/schema";
import type { Db, } from "../../db";
import type { LlamaServerBinaryProbe, } from "../../integrations/llama-server/binary-probe";
import type { LlamaServerRouterDiscoveryResult, } from "../../integrations/llama-server/discovery";
import { type LlamaServerStatusRouteOpts, llamaServerStatusRoutes, } from "./llama-server-status";

const BINARY_PROBE: LlamaServerBinaryProbe = {
  ok: true,
  binary: "/opt/llama-server",
  version: "version: 1234 (abcdef0)",
  devices: ["CUDA0: Test GPU",],
  presets: ["org/model:Q4_K_M",],
};

const ROUTER_RESULT: LlamaServerRouterDiscoveryResult = {
  ok: true,
  info: {
    role: "router",
    buildInfo: "b2134-abcdef0",
    models: [{
      id: "org/model:Q4_K_M",
      source: "cache",
      status: "unloaded",
      architecture: { inputModalities: ["text", "image",], outputModalities: ["text",], },
      contextLength: 8192,
      ownedBy: "llamacpp",
      aliases: ["alias-one",],
      tags: ["chat",],
    },],
  },
};

interface LlamaServerStatusBody {
  config: { enabled: boolean; port: number; modelPath: string | null; routerMode: boolean };
  binary: {
    path: string | null;
    ok: boolean;
    version: string | null;
    devices: string[];
    presets: string[];
    detail: string;
  };
  router: {
    baseUrl: string;
    ok: boolean;
    role: string | null;
    buildInfo: string | null;
    models: unknown[];
    reason: string | null;
    detail: string;
    httpStatus: number | null;
  };
}

function makeConfig(llamaCpp?: Record<string, unknown>,): Config {
  return { generation: { autoStart: llamaCpp ? { llamaCpp, } : undefined, }, } as unknown as Config;
}

function makeApp(userRole: string | null, overrides: Partial<LlamaServerStatusRouteOpts> = {},) {
  const app = new Elysia({ name: "test-llama-server-status", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? `test-user-${userRole}` : null,
    userRole,
  }));

  const opts: LlamaServerStatusRouteOpts = {
    database: {} as Db,
    config: makeConfig({ enabled: true, port: 9011, binaryPath: "/opt/llama-server", },),
    resolveBinary: () => "/opt/llama-server",
    probeBinary: async () => BINARY_PROBE,
    discoverRouter: async () => ROUTER_RESULT,
    ...overrides,
  };

  return app.use(llamaServerStatusRoutes(opts, "/api",),);
}

test("GET /api/admin/llama-server/status requires admin.system", async () => {
  const url = "http://localhost/api/admin/llama-server/status";
  expect((await makeApp(null,).handle(new Request(url,),)).status,).toBe(401,);
  expect((await makeApp("user",).handle(new Request(url,),)).status,).toBe(403,);
});

test("reports router-mode config, binary introspection and router models", async () => {
  const seen: { binaryPath?: string; baseUrl?: string } = {};
  const app = makeApp("admin", {
    config: makeConfig({ enabled: true, port: 9011, binaryPath: "/opt/llama-server", },),
    resolveBinary: (binaryPath,) => {
      seen.binaryPath = binaryPath;
      return "/opt/llama-server";
    },
    discoverRouter: async (baseUrl,) => {
      seen.baseUrl = baseUrl;
      return ROUTER_RESULT;
    },
  },);

  const res = await app.handle(new Request("http://localhost/api/admin/llama-server/status",),);

  expect(res.status,).toBe(200,);
  const body = await res.json() as LlamaServerStatusBody;
  expect(body,).toEqual({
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
        architecture: { inputModalities: ["text", "image",], outputModalities: ["text",], },
        contextLength: 8192,
        ownedBy: "llamacpp",
        aliases: ["alias-one",],
        tags: ["chat",],
      },],
      reason: null,
      detail: "",
      httpStatus: null,
    },
  },);

  expect(seen,).toEqual({ binaryPath: "/opt/llama-server", baseUrl: "http://127.0.0.1:9011/v1", },);
});

test("reports configured model mode, missing binary and failed router probe", async () => {
  let probed = false;
  const app = makeApp("admin", {
    config: makeConfig({ enabled: true, port: 9022, modelPath: " /models/m.gguf ", binaryPath: "/missing", },),
    resolveBinary: () => null,
    probeBinary: async () => {
      probed = true;
      return BINARY_PROBE;
    },
    discoverRouter: async () => ({
      ok: false,
      reason: "http-error",
      detail: "request answered HTTP 503 for props",
      httpStatus: 503,
    }),
  },);

  const res = await app.handle(new Request("http://localhost/api/admin/llama-server/status",),);

  expect(res.status,).toBe(200,);
  const body = await res.json() as LlamaServerStatusBody;
  expect(body.config,).toEqual({ enabled: true, port: 9022, modelPath: "/models/m.gguf", routerMode: false, },);
  expect(body.binary,).toEqual({
    path: null,
    ok: false,
    version: null,
    devices: [],
    presets: [],
    detail: "llama-server binary not found",
  },);

  expect(body.router,).toEqual({
    baseUrl: "http://127.0.0.1:9022/v1",
    ok: false,
    role: null,
    buildInfo: null,
    models: [],
    reason: "http-error",
    detail: "request answered HTTP 503 for props",
    httpStatus: 503,
  },);

  expect(probed,).toBe(false,);
});

test("defaults unconfigured autoStart and reports binary resolution failures without erroring", async () => {
  const app = makeApp("admin", {
    config: makeConfig(undefined,),
    resolveBinary: () => {
      throw new Error("Configured binaryPath does not exist: /bad",);
    },
    discoverRouter: async () => ROUTER_RESULT,
  },);

  const res = await app.handle(new Request("http://localhost/api/admin/llama-server/status",),);

  expect(res.status,).toBe(200,);
  const body = await res.json() as LlamaServerStatusBody;
  expect(body.config,).toEqual({ enabled: false, port: 9011, modelPath: null, routerMode: true, },);
  expect(body.binary.ok,).toBe(false,);
  expect(body.binary.path,).toBeNull();
  expect(body.binary.detail,).toContain("Configured binaryPath does not exist",);
  expect(body.router.baseUrl,).toBe("http://127.0.0.1:9011/v1",);
});
