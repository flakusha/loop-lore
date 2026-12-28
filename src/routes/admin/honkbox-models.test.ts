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
import {
  AdminHonkboxDownloadVerifyBody,
  handleCatalogDetail,
  handleCatalogSearch,
  handleDownloadCancel,
  handleDownloadCreate,
  handleDownloadVerify,
  handleRead,
  HonkboxModelReadResponse,
  type HonkboxModelsRouteOpts,
} from "./honkbox-models";
import { honkboxModelsRoutes, } from "./honkbox-models-catalog";

test("exported handler core enforces admin.system and exposes the expected schemas", async () => {
  const ctx = {} as Parameters<typeof handleRead>[0];
  const opts = {} as HonkboxModelsRouteOpts;
  const neverRun = async () => {
    throw new Error("unauthorized handler must not reach the bridge",);
  };

  const responses = await Promise.all([
    handleRead(ctx, opts, "models", neverRun,),
    handleCatalogSearch(ctx, opts,),
    handleCatalogDetail(ctx, opts,),
    handleDownloadCreate(ctx, opts,),
    handleDownloadVerify(ctx, opts,),
    handleDownloadCancel(ctx, opts,),
  ],);

  for (const res of responses) { expect(res.status,).toBe(401,); }
  expect(Object.keys(HonkboxModelReadResponse.properties,),).toContain("operation",);
  expect(Object.keys(AdminHonkboxDownloadVerifyBody.properties,),).toEqual(["kind", "path",],);
});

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
    refreshModels: record("refreshModels",),
    deleteModel: async (slug,) => {
      calls.push(`deleteModel:${slug}`,);
      return resultFor("deleteModel",);
    },
    unloadModel: async (slug,) => {
      calls.push(`unloadModel:${slug}`,);
      return resultFor("unloadModel",);
    },
    refreshProvenance: async (input,) => {
      calls.push(`refreshProvenance:${JSON.stringify(input ?? null,)}`,);
      return resultFor("refreshProvenance",);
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

test("lifecycle mutation routes forward their slug; bare model writes stay absent", async () => {
  const calls: string[] = [];
  const app = makeApp(
    "admin",
    (operation,) => ({ ok: true, operation: operation as never, data: { seen: operation, }, }),
    {},
    calls,
  );

  const bare = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/models", { method: "POST", },),
  );

  expect(bare.status,).toBe(404,);

  const refresh = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/models/refresh", { method: "POST", },),
  );

  expect(refresh.status,).toBe(200,);
  expect((await refresh.json() as Record<string, unknown>).operation,).toBe("refreshModels",);

  const del = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/models/qwen-2", { method: "DELETE", },),
  );

  expect(del.status,).toBe(200,);
  expect((await del.json() as Record<string, unknown>).operation,).toBe("deleteModel",);

  const unload = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/models/qwen-2/unload", { method: "POST", },),
  );

  expect(unload.status,).toBe(200,);
  expect((await unload.json() as Record<string, unknown>).operation,).toBe("unloadModel",);

  const provenance = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/catalog/provenance/refresh", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({ slugs: ["llm:a",], missingOnly: true, },),
    },),
  );

  expect(provenance.status,).toBe(200,);
  expect((await provenance.json() as Record<string, unknown>).operation,).toBe(
    "refreshProvenance",
  );

  expect(calls,).toEqual([
    "refreshModels",
    "deleteModel:qwen-2",
    "unloadModel:qwen-2",
    'refreshProvenance:{"slugs":["llm:a"],"missingOnly":true}',
  ],);
});

// ── Cycle 2b/3/4 proxies (stubbed honkbox fetch, no live calls) ──

/** Probe fixture advertising search, implemented providers, dry-run and cancel. */
function fullProbe(
  lifecycle: { dryRun?: boolean; cancel?: boolean; refresh?: boolean; delete?: boolean; unload?: boolean } = {},
): HonkboxProbeResult {
  const parsed = parseHonkboxCapabilities({
    api_version: "v1",
    server: { name: "honkbox", version: "0.9.0", },
    features: { jobs: true, },
    model_catalog_search: { sources: ["hf",], },
    downloads: {
      providers: [
        { provider: "hf", implemented: true, integrity: "digest", resume: true, rate_limit_policy: "none", },
        { provider: "direct", implemented: true, integrity: "etag_only", resume: true, rate_limit_policy: "none", },
        { provider: "comfyui_node", implemented: false, integrity: "none", resume: false, rate_limit_policy: "none", },
        { provider: "ambient_cg", implemented: true, integrity: "none", resume: false, rate_limit_policy: "none", },
      ],
    },
    model_lifecycle: {
      refresh: lifecycle.refresh ?? true,
      delete: lifecycle.delete ?? false,
      unload: lifecycle.unload ?? false,
      fit: true,
      downloads: {
        dry_run: lifecycle.dryRun ?? true,
        resume: true,
        cancel: lifecycle.cancel ?? true,
        providers: ["hf", "direct",],
      },
      sharing: { dry_run: false, methods: [], consumers: [], },
    },
  },);

  if (!parsed.ok) { throw new Error(`invalid fixture: ${parsed.error}`,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 3, cached: true, };
}

interface StubCall {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

/** Fetch stub recording calls; `respond` shapes each reply. */
function stubFetch(
  calls: StubCall[],
  respond: (url: string,) => Response,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit,) => {
    const url = input instanceof Request ? input.url : String(input,);
    const raw = init?.body;
    calls.push({
      method: init?.method ?? "GET",
      url,
      body: typeof raw === "string" ? JSON.parse(raw,) as unknown : null,
    },);

    return respond(url,);
  }) as typeof fetch;
}

/** Build an app probing `fullProbe` and proxying through the fetch stub. */
function makeProxyApp(
  userRole: string | null,
  calls: StubCall[],
  respond: (url: string,) => Response,
  overrides: Partial<HonkboxModelsRouteOpts> = {},
) {
  return makeApp(userRole, () => okResult({},), {
    probe: async () => fullProbe(),
    fetchFn: stubFetch(calls, respond,),
    ...overrides,
  },);
}

test("catalog search proxies q/source/limit and scrubs credential-shaped keys", async () => {
  const calls: StubCall[] = [];
  const sha256 = "b".repeat(64,);
  const app = makeProxyApp("admin", calls, () =>
    Response.json({
      source: "hf",
      query: "qwen",
      limit: 5,
      truncated: false,
      results: [{
        source: "hf",
        model_id: "owner/model",
        download_url: `${BASE}/x?key=${SECRET}`,
        token: SECRET,
        files: [{
          path: "model.gguf",
          sha256,
          download_ref: { source: "hf", repo: "owner/model", file: "model.gguf", },
        },],
      },],
    },),);

  const res = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/model-catalog/search?q=qwen&source=hf&limit=5",),
  );

  expect(res.status,).toBe(200,);
  const text = await res.text();
  const body = JSON.parse(text,) as Record<string, unknown>;
  expect(body.operation,).toBe("catalogSearch",);
  expect(body.ok,).toBe(true,);
  const data = body.data as {
    results: {
      modelId: string;
      files: { sha256?: string; path?: string; downloadRef: { repo: string } }[];
    }[];
  };

  expect(data.results[0]?.modelId,).toBe("owner/model",);
  expect(data.results[0]?.files[0]?.sha256,).toBe(sha256,);
  expect(data.results[0]?.files[0]?.path,).toBeUndefined();
  expect(data.results[0]?.files[0]?.downloadRef.repo,).toBe("owner/model",);
  expect(text,).not.toContain(SECRET,);
  expect(calls,).toHaveLength(1,);
  expect(calls[0]?.method,).toBe("GET",);
  expect(calls[0]?.url,).toBe(`${BASE}/model-catalog/search?q=qwen&source=hf&limit=5`,);
});

test("catalog search without the advertised capability stays unavailable and never transports", async () => {
  const calls: StubCall[] = [];
  const app = makeProxyApp("admin", calls, () => Response.json({},), {
    probe: async () => successProbe(),
  },);

  const res = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/model-catalog/search?q=qwen",),
  );

  const body = await res.json() as Record<string, unknown>;
  expect(body.ok,).toBe(false,);
  expect(body.state,).toBe("unavailable",);
  expect(body.probeReason,).toBeNull();
  expect(calls,).toHaveLength(0,);
});

test("catalog detail forwards the wildcard owner/name id and refuses unadvertised sources", async () => {
  const calls: StubCall[] = [];
  const app = makeProxyApp(
    "admin",
    calls,
    () => Response.json({ source: "hf", model_id: "owner/model", files: [], },),
  );

  const res = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/model-catalog/hf/owner/model",),
  );

  expect(res.status,).toBe(200,);
  const body = await res.json() as Record<string, unknown>;
  expect(body.operation,).toBe("catalogDetail",);
  expect(body.ok,).toBe(true,);
  expect(calls[0]?.url,).toBe(`${BASE}/model-catalog/hf/owner/model`,);

  const refused = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/model-catalog/nope/owner/model",),
  );

  const refusedBody = await refused.json() as Record<string, unknown>;
  expect(refusedBody.state,).toBe("unavailable",);
  expect(calls,).toHaveLength(1,);
});

test("download create maps the body to the honkbox wire shape with token_env name only", async () => {
  const calls: StubCall[] = [];
  const app = makeProxyApp("admin", calls, () => Response.json({ id: "dl_1", state: "queued", }, { status: 202, },),);

  const revision = "a".repeat(40,);
  const expectedSha256 = "b".repeat(64,);

  const res = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/downloads", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({
        repo: "owner/model",
        file: "model.gguf",
        kind: "llm",
        revision,
        expectedSha256,
        dryRun: false,
        resume: true,
        tokenEnv: "HF_TOKEN",
      },),
    },),
  );

  expect(res.status,).toBe(200,);
  const body = await res.json() as Record<string, unknown>;
  expect(body.operation,).toBe("downloadCreate",);
  expect(body.ok,).toBe(true,);
  expect((body.data as Record<string, unknown>).id,).toBe("dl_1",);
  expect(calls[0]?.method,).toBe("POST",);
  expect(calls[0]?.url,).toBe(`${BASE}/downloads`,);
  expect(calls[0]?.body,).toEqual({
    kind: "llm",
    repo: "owner/model",
    file: "model.gguf",
    revision,
    expected_sha256: expectedSha256,
    dry_run: false,
    resume: true,
    token_env: "HF_TOKEN",
  },);
});

test("download create forwards tree-plan options, ambient_cg and ocr", async () => {
  const calls: StubCall[] = [];
  const app = makeProxyApp(
    "admin",
    calls,
    () => Response.json({ id: "dl_2", state: "queued", }, { status: 202, },),
  );

  const res = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/downloads", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({
        repo: "owner/model",
        file: "model.onnx",
        kind: "ocr",
        provider: "ambient_cg",
        allowPatterns: ["*.safetensors", " ",],
        ignorePatterns: ["*.bin",],
        destinationRoot: "sub/dir",
      },),
    },),
  );

  expect(res.status,).toBe(200,);
  expect((await res.json() as Record<string, unknown>).ok,).toBe(true,);
  expect(calls[0]?.body,).toEqual({
    kind: "ocr",
    repo: "owner/model",
    file: "model.onnx",
    provider: "ambient_cg",
    allow_patterns: ["*.safetensors",],
    ignore_patterns: ["*.bin",],
    destination_root: "sub/dir",
  },);
});

test("model refresh/delete/unload proxy their exact honkbox paths when advertised", async () => {
  const calls: StubCall[] = [];
  const app = makeProxyApp("admin", calls, () => Response.json({ ok: true, },), {
    // Exercise the real gated bridge over the stub transport, not the bridge seam.
    createBridge: undefined,
    probe: async () => fullProbe({ delete: true, unload: true, },),
  },);

  const refresh = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/models/refresh", { method: "POST", },),
  );

  expect(refresh.status,).toBe(200,);
  const del = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/models/qwen%202", { method: "DELETE", },),
  );

  expect(del.status,).toBe(200,);
  const unload = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/models/qwen-2/unload", { method: "POST", },),
  );

  expect(unload.status,).toBe(200,);

  expect(calls.map((call,) => `${call.method} ${call.url}`),).toEqual([
    `POST ${BASE}/models/refresh`,
    `DELETE ${BASE}/models/qwen%202`,
    `POST ${BASE}/models/qwen-2/unload`,
  ],);
});

test("mutation routes refuse in-band when their flag is off and never transport", async () => {
  const calls: StubCall[] = [];
  const app = makeProxyApp("admin", calls, () => Response.json({ ok: true, },), {
    createBridge: undefined,
  },);

  // fullProbe advertises refresh but not delete/unload.
  for (
    const [method, path,] of [["DELETE", "/models/qwen",], ["POST", "/models/qwen/unload",],] as const
  ) {
    const res = await app.handle(
      new Request(`http://localhost/api/v1/admin/honkbox${path}`, { method, },),
    );

    expect(res.status,).toBe(200,);
    expect((await res.json() as Record<string, unknown>).state,).toBe("unavailable",);
  }

  expect(calls,).toHaveLength(0,);
});

test("provenance refresh proxies slugs/missingOnly and returns the upstream body", async () => {
  const calls: StubCall[] = [];
  const app = makeProxyApp("admin", calls, () => Response.json({ outcomes: [], },), {
    createBridge: undefined,
  },);

  const res = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/catalog/provenance/refresh", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({ slugs: ["llm:a",], missingOnly: false, },),
    },),
  );

  expect(res.status,).toBe(200,);
  const body = await res.json() as Record<string, unknown>;
  expect(body.operation,).toBe("refreshProvenance",);
  expect(body.ok,).toBe(true,);
  expect(calls[0]?.method,).toBe("POST",);
  expect(calls[0]?.url,).toBe(`${BASE}/catalog/provenance/refresh`,);
  expect(calls[0]?.body,).toEqual({ slugs: ["llm:a",], missing_only: false, },);
});

test("download verify proxies kind/path and scrubs the verdict path", async () => {
  const calls: StubCall[] = [];
  const sha256 = "c".repeat(64,);
  const app = makeProxyApp(
    "admin",
    calls,
    () => Response.json({ kind: "llm", path: "models/flux.gguf", state: "ok", sha256, bytes: 42, },),
  );

  const res = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/downloads/verify", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({ kind: "llm", path: "flux.gguf", },),
    },),
  );

  expect(res.status,).toBe(200,);
  const body = await res.json() as Record<string, unknown>;
  expect(body.operation,).toBe("downloadVerify",);
  expect(body.ok,).toBe(true,);
  expect((body.data as Record<string, unknown>).sha256,).toBe(sha256,);
  expect((body.data as Record<string, unknown>).path,).toBeUndefined();
  expect(calls[0]?.method,).toBe("POST",);
  expect(calls[0]?.url,).toBe(`${BASE}/downloads/verify`,);
  expect(calls[0]?.body,).toEqual({ kind: "llm", path: "flux.gguf", },);
});

test("download create refuses a reserved provider locally without transport", async () => {
  const calls: StubCall[] = [];
  const app = makeProxyApp("admin", calls, () => Response.json({},),);

  const res = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/downloads", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({ url: "https://example.com/x.gguf", kind: "llm", provider: "comfyui_node", },),
    },),
  );

  const body = await res.json() as Record<string, unknown>;
  expect(body.ok,).toBe(false,);
  expect(body.state,).toBe("unavailable",);
  expect(calls,).toHaveLength(0,);
});

test("download create refuses a dry run when the flag is not advertised", async () => {
  const calls: StubCall[] = [];
  const app = makeProxyApp("admin", calls, () => Response.json({},), {
    probe: async () => fullProbe({ dryRun: false, },),
  },);

  const res = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/downloads", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({ repo: "owner/model", file: "model.gguf", kind: "llm", dryRun: true, },),
    },),
  );

  const body = await res.json() as Record<string, unknown>;
  expect(body.state,).toBe("unavailable",);
  expect(calls,).toHaveLength(0,);
});

test("download create refuses a missing or ambiguous source form locally", async () => {
  const calls: StubCall[] = [];
  const app = makeProxyApp("admin", calls, () => Response.json({},),);

  const res = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/downloads", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({
        kind: "llm",
        url: "https://example.com/x.gguf",
        repo: "owner/model",
        file: "model.gguf",
      },),
    },),
  );

  const body = await res.json() as Record<string, unknown>;
  expect(body.state,).toBe("unavailable",);
  expect(calls,).toHaveLength(0,);
});

test("download create and cancel require admin.system", async () => {
  const calls: StubCall[] = [];
  const app = makeProxyApp("user", calls, () => Response.json({},),);

  const post = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/downloads", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({ url: "https://example.com/x.gguf", kind: "llm", },),
    },),
  );

  expect(post.status,).toBe(403,);
  const del = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/downloads/dl_1", { method: "DELETE", },),
  );

  expect(del.status,).toBe(403,);
  expect(calls,).toHaveLength(0,);
});

test("download cancel passes through upstream 204 and 409", async () => {
  const calls: StubCall[] = [];
  let nextStatus = 204;
  const app = makeProxyApp(
    "admin",
    calls,
    () => nextStatus === 204 ? new Response(null, { status: 204, },) : new Response("finished", { status: 409, },),
  );

  const ok = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/downloads/dl_1", { method: "DELETE", },),
  );

  expect(ok.status,).toBe(204,);
  expect(await ok.text(),).toBe("",);

  nextStatus = 409;
  const conflict = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/downloads/dl_1", { method: "DELETE", },),
  );

  expect(conflict.status,).toBe(409,);
  const body = await conflict.json() as Record<string, unknown>;
  expect(body.operation,).toBe("downloadCancel",);
  expect(body.ok,).toBe(false,);
  expect(body.httpStatus,).toBe(409,);
  expect(calls.map((call,) => `${call.method} ${call.url}`),).toEqual([
    `DELETE ${BASE}/downloads/dl_1`,
    `DELETE ${BASE}/downloads/dl_1`,
  ],);
});

test("download cancel without the advertised flag refuses locally with 400", async () => {
  const calls: StubCall[] = [];
  const app = makeProxyApp("admin", calls, () => new Response(null, { status: 204, },), {
    probe: async () => fullProbe({ cancel: false, },),
  },);

  const res = await app.handle(
    new Request("http://localhost/api/v1/admin/honkbox/downloads/dl_1", { method: "DELETE", },),
  );

  expect(res.status,).toBe(400,);
  const body = await res.json() as Record<string, unknown>;
  expect(body.state,).toBe("unavailable",);
  expect(calls,).toHaveLength(0,);
});

test("a poll-observed done download triggers the rescan seam exactly once per id", async () => {
  const seen: string[] = [];
  const app = makeApp("admin", (operation,) => ({
    ok: true,
    operation: operation as never,
    data: operation === "downloads"
      ? { downloads: [{ id: "dl_done_once", state: "done", }, { id: "dl_running_1", state: "running", },], }
      : { id: "dl_done_once", state: "done", },
  }), {
    onDownloadDone: (id,) => {
      seen.push(id,);
    },
  },);

  await app.handle(new Request("http://localhost/api/v1/admin/honkbox/downloads",),);
  await app.handle(new Request("http://localhost/api/v1/admin/honkbox/downloads/dl_done_once",),);
  await app.handle(new Request("http://localhost/api/v1/admin/honkbox/downloads",),);
  expect(seen,).toEqual(["dl_done_once",],);
});

test("a direct-array downloads payload also triggers the rescan seam", async () => {
  const seen: string[] = [];
  const app = makeApp("admin", (operation,) => ({
    ok: true,
    operation: operation as never,
    data: operation === "downloads" ? [{ id: "dl_array_done", state: "done", },] : { id: "dl_array_done", },
  }), {
    onDownloadDone: (id,) => {
      seen.push(id,);
    },
  },);

  await app.handle(new Request("http://localhost/api/v1/admin/honkbox/downloads",),);
  expect(seen,).toEqual(["dl_array_done",],);
});
