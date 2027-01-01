// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Admin preflight surface tests use an injected preflight seam — no probes. */

import { expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Config, } from "../../config/schema";
import type { Db, } from "../../db";
import type { PreflightOptions, PreflightRow, } from "../../services/backends";
import { type BackendsRouteOpts, backendsRoutes, } from "./backends";

const ROWS: PreflightRow[] = [
  { id: "sqlite", status: "builtin", },
  { id: "llama-server", status: "found", },
  { id: "sd-server", status: "missing", hint: "install sd.cpp", },
  { id: "llama-swap", status: "found", },
  { id: "honkbox", status: "found", },
  { id: "python", status: "found", },
  { id: "blender", status: "found", },
  { id: "comfyui", status: "reachable", },
  { id: "vllm", status: "unreachable", hint: "docker/podman recipe", },
];

function makeConfig(autoStart: NavConfigAutoStart,): Config {
  return { generation: { autoStart, }, } as unknown as Config;
}

interface NavConfigAutoStart {
  llamaCpp?: { binaryPath?: string };
  sdCpp?: { binaryPath?: string };
  llamaSwap?: { binaryPath?: string };
  honkbox?: { binaryPath?: string };
  comfyui?: { baseUrl?: string };
}

function makeApp(
  userRole: string | null,
  config: Config,
  preflight?: (options: PreflightOptions,) => Promise<PreflightRow[]>,
) {
  const app = new Elysia({ name: "test-backends-preflight", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? "test-admin" : null,
    userRole,
  }));

  const opts: BackendsRouteOpts = {
    database: {} as Db,
    config,
    ...(preflight ? { preflight, } : {}),
  };

  return app.use(backendsRoutes(opts, "/api/v1",),);
}

test("GET /api/v1/admin/backends/preflight requires admin.system", async () => {
  const config = makeConfig({},);
  const url = "http://localhost/api/v1/admin/backends/preflight";
  expect((await makeApp(null, config, async () => ROWS,).handle(new Request(url,),)).status,).toBe(401,);
  expect((await makeApp("user", config, async () => ROWS,).handle(new Request(url,),)).status,).toBe(403,);
});

test("GET /api/v1/admin/backends/preflight returns preflight rows and maps config paths/URL", async () => {
  let received: PreflightOptions | undefined;
  const app = makeApp(
    "admin",
    makeConfig({
      llamaCpp: { binaryPath: "/opt/llama/llama-server", },
      sdCpp: { binaryPath: "/opt/sd/sd-server", },
      llamaSwap: { binaryPath: "/opt/swap/llama-swap", },
      honkbox: { binaryPath: "/opt/honkbox", },
      comfyui: { baseUrl: "http://127.0.0.1:8188", },
    },),
    async (options,) => {
      received = options;
      return ROWS;
    },
  );

  const res = await app.handle(new Request("http://localhost/api/v1/admin/backends/preflight",),);
  expect(res.status,).toBe(200,);
  const body = await res.json() as { backends: PreflightRow[] };
  expect(body.backends,).toEqual(ROWS,);
  expect(body.backends.find((row,) => row.id === "vllm"),).toEqual({
    id: "vllm",
    status: "unreachable",
    hint: "docker/podman recipe",
  },);

  expect(received,).toEqual({
    binaryPaths: {
      "llama-server": "/opt/llama/llama-server",
      "sd-server": "/opt/sd/sd-server",
      "llama-swap": "/opt/swap/llama-swap",
      honkbox: "/opt/honkbox",
    },
    urls: { comfyui: "http://127.0.0.1:8188", },
  },);

  for (const row of body.backends) {
    expect(Object.keys(row,).every((key,) => ["id", "status", "hint",].includes(key,)),).toBe(true,);
  }
});

test("GET /api/v1/admin/backends/preflight omits urls when comfyui baseUrl is unset", async () => {
  let received: PreflightOptions | undefined;
  const app = makeApp("admin", makeConfig({},), async (options,) => {
    received = options;
    return [];
  },);

  const res = await app.handle(new Request("http://localhost/api/v1/admin/backends/preflight",),);
  expect(res.status,).toBe(200,);
  expect(received?.urls,).toBeUndefined();
});
