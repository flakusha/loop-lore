// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin honkbox model-lifecycle route tests. Endpoint, probe and bridge are
 * all injected seams: no network, no DB and no module cache state.
 */
import { expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Config, } from "../../config/schema";
import type { Db, } from "../../db";
import {
  type HonkboxProbeResult,
  parseHonkboxCapabilities,
} from "../../integrations/honkbox/capabilities";
import type {
  HonkboxModelLifecycleBridge,
  HonkboxModelReadResult,
} from "../../integrations/honkbox/model-lifecycle";
import { type HonkboxModelsRouteOpts, honkboxModelsRoutes, } from "./honkbox-models";

const SECRET = "super-secret-honkbox-key";
const BASE = "http://127.0.0.1:9010/v1";

/** Minimal successful probe built from the parsed wire document. */
function successProbe(): HonkboxProbeResult {
  const parsed = parseHonkboxCapabilities({
    api_version: "v1",
    server: { name: "honkbox", version: "0.9.0", },
    features: { jobs: true, },
    model_lifecycle: {
      refresh: true,
      delete: false,
      unload: false,
      fit: true,
      downloads: { dry_run: true, resume: true, cancel: false, providers: ["hf",], },
      sharing: { dry_run: false, methods: [], consumers: [], },
    },
  },);

  if (!parsed.ok) { throw new Error(`invalid fixture: ${parsed.error}`,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 3, cached: true, };
}

/** Stub bridge recording every call; `resultFor` shapes each reply. */
function stubBridge(
  calls: string[],
  resultFor: (operation: string,) => HonkboxModelReadResult,
): HonkboxModelLifecycleBridge {
  const record = (label: string,) => async () => {
    calls.push(label,);
    return resultFor(label.split(":",)[0] ?? label,);
  };

  return {
    listModels: record("models",),
    listCatalog: record("catalog",),
    getFit: record("fit",),
    getModelFit: async (slug,) => {
      calls.push(`modelFit:${slug}`,);
      return resultFor("modelFit",);
    },
    listDownloads: record("downloads",),
    getDownload: async (id,) => {
      calls.push(`download:${id}`,);
      return resultFor("download",);
    },
  };
}

/** Build an isolated app with an injected role and route seams. */
function makeApp(
  userRole: string | null,
  resultFor: (operation: string,) => HonkboxModelReadResult,
  overrides: Partial<HonkboxModelsRouteOpts> = {},
  calls: string[] = [],
  bridgeBuilds: { count: number } = { count: 0, },
) {
  const app = new Elysia({ name: "test-honkbox-models", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? "test-admin" : null,
    userRole,
  }));

  const opts: HonkboxModelsRouteOpts = {
    database: {} as Db,
    config: {} as Config,
    resolveEndpoint: async () => ({ baseUrl: BASE, apiKey: SECRET, }),
    probe: async () => successProbe(),
    createBridge: () => {
      bridgeBuilds.count += 1;
      return stubBridge(calls, resultFor,);
    },
    ...overrides,
  };

  return app.use(honkboxModelsRoutes(opts, "/api/v1",),);
}

const okResult = (data: unknown,): HonkboxModelReadResult => ({
  ok: true,
  operation: "models",
  data,
});

test("model reads require admin.system like the status route", async () => {
  const anonymous = makeApp(null, () => okResult({},),);
  const plain = makeApp("user", () => okResult({},),);
  const url = "http://localhost/api/v1/admin/honkbox/models";
  expect((await anonymous.handle(new Request(url,),)).status,).toBe(401,);
  expect((await plain.handle(new Request(url,),)).status,).toBe(403,);
});

test("ok read passes scrubbed data and never leaks endpoint or credential", async () => {
  const app = makeApp("admin", () =>
    okResult({
      data: [{
        id: "qwen",
        slug: "qwen",
        kind: "llm",
        path: "/srv/honkbox/models/qwen.gguf",
        download_url: `${BASE}/files/qwen?key=${SECRET}`,
        nested: { token: SECRET, score: 9, },
      },],
    },),);

  const res = await app.handle(new Request("http://localhost/api/v1/admin/honkbox/models",),);
  expect(res.status,).toBe(200,);
  const text = await res.text();
  const body = JSON.parse(text,) as Record<string, unknown>;
  expect(body.ok,).toBe(true,);
  expect(body.state,).toBe("ok",);
  expect(body.operation,).toBe("models",);
  expect(body.probeReason,).toBeNull();
  const data = body.data as { data: Record<string, unknown>[] };
  expect(data.data[0]?.slug,).toBe("qwen",);
  expect(data.data[0]?.path,).toBeUndefined();
  expect(data.data[0]?.download_url,).toBeUndefined();
  expect((data.data[0]?.nested as Record<string, unknown>)?.token,).toBeUndefined();
  expect((data.data[0]?.nested as Record<string, unknown>)?.score,).toBe(9,);
  expect(text,).not.toContain(SECRET,);
  expect(text,).not.toContain(BASE,);
  expect(text,).not.toContain("/srv/honkbox",);
});

test("unavailable bridge result is distinct in-band success, not fake-empty", async () => {
  const app = makeApp("admin", () => ({
    ok: false,
    operation: "models",
    reason: "unavailable",
    detail: "honkbox model_lifecycle not advertised by this server",
  }),);

  const res = await app.handle(new Request("http://localhost/api/v1/admin/honkbox/models",),);
  expect(res.status,).toBe(200,);
  const body = await res.json() as Record<string, unknown>;
  expect(body.ok,).toBe(false,);
  expect(body.state,).toBe("unavailable",);
  expect(body.data,).toBeNull();
});

test("unconfigured honkbox reports unavailable without building a bridge", async () => {
  const bridgeBuilds = { count: 0, };
  const app = makeApp(
    "admin",
    () => okResult({},),
    {
      resolveEndpoint: async () => undefined,
    },
    [],
    bridgeBuilds,
  );

  const res = await app.handle(new Request("http://localhost/api/v1/admin/honkbox/fit",),);
  expect(res.status,).toBe(200,);
  const body = await res.json() as Record<string, unknown>;
  expect(body.state,).toBe("unavailable",);
  expect(body.probeReason,).toBe("not-configured",);
  expect(body.data,).toBeNull();
  expect(bridgeBuilds.count,).toBe(0,);
});

test("probe failure degrades to unavailable and never leaks probe detail", async () => {
  const app = makeApp("admin", () => ({
    ok: false,
    operation: "catalog",
    reason: "unavailable",
    detail: "honkbox model_lifecycle not advertised by this server",
  }), {
    probe: async (endpoint,) => ({
      ok: false,
      reason: "unreachable",
      detail: `GET ${endpoint.baseUrl}/capabilities failed with key ${String(endpoint.apiKey,)}`,
    }),
  },);

  const res = await app.handle(new Request("http://localhost/api/v1/admin/honkbox/catalog",),);
  expect(res.status,).toBe(200,);
  const text = await res.text();
  const body = JSON.parse(text,) as Record<string, unknown>;
  expect(body.state,).toBe("unavailable",);
  expect(body.probeReason,).toBe("unreachable",);
  expect(text,).not.toContain(SECRET,);
  expect(text,).not.toContain(BASE,);
});

test("per-slug fit and per-id download reads forward the route param", async () => {
  const calls: string[] = [];
  const app = makeApp(
    "admin",
    (operation,) => ({
      ok: true,
      operation: operation as never,
      data: { seen: operation, },
    }),
    {},
    calls,
  );

  const fitRes = await app.handle(new Request("http://localhost/api/v1/admin/honkbox/models/qwen-2-5/fit",),);
  expect(fitRes.status,).toBe(200,);
  const fitBody = await fitRes.json() as Record<string, unknown>;
  expect(fitBody.operation,).toBe("modelFit",);

  const dlRes = await app.handle(new Request("http://localhost/api/v1/admin/honkbox/downloads/job-42",),);
  expect(dlRes.status,).toBe(200,);
  const dlBody = await dlRes.json() as Record<string, unknown>;
  expect(dlBody.operation,).toBe("download",);

  expect(calls,).toEqual(["modelFit:qwen-2-5", "download:job-42",],);
});

test("no mutation verb exists on the model reads", async () => {
  const app = makeApp("admin", () => okResult({},),);
  const post = await app.handle(new Request("http://localhost/api/v1/admin/honkbox/models", { method: "POST", },),);
  expect(post.status,).toBe(404,);
  const del = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/models/qwen", { method: "DELETE", },),
  );

  expect(del.status,).toBe(404,);
});
