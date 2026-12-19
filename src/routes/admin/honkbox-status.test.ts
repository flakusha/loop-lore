// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin honkbox status route tests. Both seams are injected: no network, no
 * DB and no module cache state, so tests are order-independent.
 */
import { Value, } from "@sinclair/typebox/value";
import { expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Config, } from "../../config/schema";
import type { Db, } from "../../db";
import {
  type HonkboxProbeResult,
  parseHonkboxCapabilities,
} from "../../integrations/honkbox/capabilities";
import { type HonkboxStatusRouteOpts, honkboxStatusRoutes, } from "./honkbox-status";
import {
  capabilitiesView,
  emptyCapabilitiesView,
  HonkboxCapabilitiesResponse,
} from "./honkbox-status-capabilities";

const SECRET = "super-secret-honkbox-key";
const BASE = "http://127.0.0.1:9010/v1";
const URL_PATH = "http://localhost/api/v1/admin/honkbox/status";

/** Landed capability document with a queue and one external tool. */
const CAPABILITIES = {
  api_version: "v1",
  server: { name: "honkbox", version: "0.9.0", },
  features: { jobs: true, events: true, blender: true, artifact_delivery: true, },
  auth: { mode: "bearer", },
  scopes: { enabled: true, scopes: ["HONKBOX_READ_KEY",], },
  tools: {
    tool_choice_honored: ["auto",],
    tool_choice_clamped: [],
    tool_choice_named_function_clamped: false,
    parallel_tool_calls: false,
  },
  queue: {
    gpu_slots: 2,
    queue_wait_secs: 45,
    retry_after_secs: 5,
    kinds: [],
  },
  external_tools: {
    tools: [{
      id: "blender",
      capabilities: ["gltf-binary",],
      devices: ["cpu",],
      available: true,
    },],
  },
  storage: { data_dir_present: true, },
  openapi: "/v1/openapi.json",
  models: "/v1/models",
};

/** A successful probe built from the parsed wire document. */
function successProbe(): HonkboxProbeResult {
  const parsed = parseHonkboxCapabilities(CAPABILITIES,);
  if (!parsed.ok) { throw new Error(`invalid fixture: ${parsed.error}`,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 3, cached: true, };
}

/** Build an isolated app with an injected role and route seams. */
function makeApp(
  userRole: string | null,
  overrides: Partial<HonkboxStatusRouteOpts> = {},
  probeCalls: { count: number } = { count: 0, },
) {
  const app = new Elysia({ name: "test-honkbox-status", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? "test-admin" : null,
    userRole,
  }));

  const opts: HonkboxStatusRouteOpts = {
    database: {} as Db,
    config: {} as Config,
    resolveEndpoint: async () => ({ baseUrl: BASE, apiKey: SECRET, }),
    probe: async () => {
      probeCalls.count += 1;
      return successProbe();
    },
    ...overrides,
  };

  return app.use(honkboxStatusRoutes(opts, "/api/v1",),);
}

test("GET /api/v1/admin/honkbox/status requires admin.system", async () => {
  const anonymous = makeApp(null,);
  const plain = makeApp("user",);
  expect((await anonymous.handle(new Request(URL_PATH,),)).status,).toBe(401,);
  expect((await plain.handle(new Request(URL_PATH,),)).status,).toBe(403,);
});

test("unconfigured honkbox reports unavailable without probing", async () => {
  const probeCalls = { count: 0, };
  const app = makeApp("admin", {
    resolveEndpoint: async () => undefined,
    probe: async () => {
      probeCalls.count += 1;
      return successProbe();
    },
  }, probeCalls,);

  const res = await app.handle(new Request(URL_PATH,),);
  expect(res.status,).toBe(200,);
  const body = await res.json() as Record<string, unknown>;
  expect(body.state,).toBe("unavailable",);
  expect(body.availability,).toBe(false,);
  expect(body.configured,).toBe(false,);
  expect(body.reason,).toBe("not-configured",);
  expect(body.gpuSlots,).toBeNull();
  expect(probeCalls.count,).toBe(0,);
});

test("probe failure reports unavailable and never leaks the URL or credential", async () => {
  let probedKey: string | undefined;
  const app = makeApp("admin", {
    probe: async (endpoint,) => {
      probedKey = endpoint.apiKey;
      return {
        ok: false,
        reason: "unreachable",
        detail: `GET ${endpoint.baseUrl}/capabilities failed with key ${String(endpoint.apiKey,)}`,
      };
    },
  },);

  const res = await app.handle(new Request(URL_PATH,),);
  expect(res.status,).toBe(200,);
  const text = await res.text();
  const body = JSON.parse(text,) as Record<string, unknown>;
  expect(probedKey,).toBe(SECRET,);
  expect(body.state,).toBe("unavailable",);
  expect(body.availability,).toBe(false,);
  expect(body.configured,).toBe(true,);
  expect(body.reason,).toBe("unreachable",);
  expect(body.gpuSlots,).toBeNull();
  expect(text,).not.toContain(SECRET,);
  expect(text,).not.toContain(BASE,);
});

test("probe 401 and 403 surface as distinct auth-rejected vs scope-denied reasons", async () => {
  for (const [httpStatus, reason,] of [[401, "auth-rejected",], [403, "scope-denied",],] as const) {
    const app = makeApp("admin", {
      probe: async () => ({
        ok: false as const,
        reason: "http-error" as const,
        detail: `capabilities request answered HTTP ${String(httpStatus,)}`,
        httpStatus,
      }),
    },);

    const res = await app.handle(new Request(URL_PATH,),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as Record<string, unknown>;
    expect(body.state,).toBe("unavailable",);
    expect(body.reason,).toBe(reason,);
  }
});

test("successful probe exposes queue, flags and external-tool availability", async () => {
  const res = await makeApp("admin",).handle(new Request(URL_PATH,),);
  expect(res.status,).toBe(200,);
  const text = await res.text();
  const body = JSON.parse(text,) as Record<string, unknown>;

  expect(body.state,).toBe("available",);
  expect(body.availability,).toBe(true,);
  expect(body.configured,).toBe(true,);
  expect(body.gpuSlots,).toBe(2,);
  expect(body.queueWaitSecs,).toBe(45,);
  expect(body.retryAfterSecs,).toBe(5,);
  expect(body.jobsEnabled,).toBe(true,);
  expect(body.eventsEnabled,).toBe(true,);
  expect(body.toolsEnabled,).toBe(true,);
  expect(body.externalTools,).toEqual([{ id: "blender", available: true, },],);
  expect(body.scopesEnabled,).toBe(true,);
  expect(body.scopeConsumers,).toEqual(["HONKBOX_READ_KEY",],);
  expect(body.cached,).toBe(true,);
  expect(text,).not.toContain(SECRET,);
  expect(text,).not.toContain(BASE,);
});

test("file-config endpoint resolves without touching the secret store", async () => {
  const res = await makeApp("admin", {
    config: {
      generation: {
        providers: {
          openaiCompatible: [{ name: "honkbox", baseUrl: BASE, apiKey: SECRET, },],
        },
      },
    } as unknown as Config,
    resolveEndpoint: undefined,
  },).handle(new Request(URL_PATH,),);

  expect(res.status,).toBe(200,);
  const body = await res.json() as Record<string, unknown>;
  expect(body.state,).toBe("available",);
  expect(body.configured,).toBe(true,);
  expect(body.scopesEnabled,).toBe(true,);
});

test("probe without the scopes section reports disabled with empty consumers", async () => {
  const { scopes: _omitted, ...doc } = CAPABILITIES;
  const parsed = parseHonkboxCapabilities(doc,);
  if (!parsed.ok) { throw new Error(`invalid fixture: ${parsed.error}`,); }
  const probe: HonkboxProbeResult = {
    ok: true,
    capabilities: parsed.capabilities,
    supported: true,
    latencyMs: 3,
    cached: true,
  };

  const res = await makeApp("admin", { probe: async () => probe, },).handle(new Request(URL_PATH,),);
  expect(res.status,).toBe(200,);
  const body = await res.json() as Record<string, unknown>;
  expect(body.state,).toBe("available",);
  expect(body.scopesEnabled,).toBe(false,);
  expect(body.scopeConsumers,).toEqual([],);
});

/** Rich capability document: formats, queue kinds, recognizers, mesh/nsfw. */
const RICH_CAPABILITIES = {
  api_version: "v1",
  server: { name: "honkbox", version: "0.9.0", },
  features: {
    jobs: true,
    events: true,
    lora: true,
    vad: true,
    rerank: true,
    decisions: true,
    texture_postprocess: true,
    fizgig: true,
    artifact_delivery: true,
    vision: { built: true, models: 3, },
    controlnet: { available: true, models: 2, },
    audio_cpp: { built: true, stt_families: ["whisper",], tts_families: [], },
  },
  formats: {
    read: ["png",],
    write: [{ format: "png", compression: false, }, { format: "webp", compression: true, },],
    limits: {
      output_compression: { min: 50, max: 95, applies_to: "webp", },
      body_bytes: 1048576,
    },
  },
  queue: {
    gpu_slots: 2,
    queue_wait_secs: 45,
    retry_after_secs: 5,
    kinds: [{ kind: "image", queue_cap: 4, ttl_secs: 900, },],
  },
  recognition: { barcode: true, ocr: false, },
  image_ops: { ops: ["matting",], matting_available: true, },
  mesh: { enabled: true, },
  nsfw: { available: true, },
  signed_urls: { enabled: false, },
  auth: { mode: "bearer", },
  storage: { data_dir_present: true, },
  openapi: "/v1/openapi.json",
  models: "/v1/models",
};

/** A successful probe built from the rich capability document. */
function richProbe(): HonkboxProbeResult {
  const parsed = parseHonkboxCapabilities(RICH_CAPABILITIES,);
  if (!parsed.ok) { throw new Error(`invalid fixture: ${parsed.error}`,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 4, cached: false, };
}

test("available probe exposes the advertised capability surface", async () => {
  const res = await makeApp("admin", { probe: async () => richProbe(), },).handle(new Request(URL_PATH,),);
  expect(res.status,).toBe(200,);
  const body = await res.json() as {
    capabilities: {
      features: Record<string, boolean>;
      writeFormats: { format: string; compression: boolean }[];
      outputCompression: { min: number; max: number; appliesTo: string; bodyBytes: number };
      queueKinds: { kind: string; queueCap: number; ttlSecs: number }[];
      recognition: { barcode: boolean; ocr: boolean } | null;
    };
  };

  expect(body.capabilities.features.vision,).toBe(true,);
  expect(body.capabilities.features.controlnet,).toBe(true,);
  expect(body.capabilities.features.lora,).toBe(true,);
  expect(body.capabilities.features.vad,).toBe(true,);
  expect(body.capabilities.features.recognition,).toBe(true,);
  expect(body.capabilities.features.decisions,).toBe(true,);
  expect(body.capabilities.features.rerank,).toBe(true,);
  expect(body.capabilities.features.texturePostprocess,).toBe(true,);
  expect(body.capabilities.features.fizgig,).toBe(true,);
  expect(body.capabilities.features.nsfw,).toBe(true,);
  expect(body.capabilities.features.mesh,).toBe(true,);
  expect(body.capabilities.features.signedUrls,).toBe(false,);
  expect(body.capabilities.features.artifactDelivery,).toBe(true,);
  expect(body.capabilities.features.imageOps,).toBe(true,);
  expect(body.capabilities.features.audioCpp,).toBe(true,);
  expect(body.capabilities.writeFormats,).toEqual([
    { format: "png", compression: false, },
    { format: "webp", compression: true, },
  ],);

  expect(body.capabilities.outputCompression,).toEqual({
    min: 50,
    max: 95,
    appliesTo: "webp",
    bodyBytes: 1048576,
  },);

  expect(body.capabilities.queueKinds,).toEqual([{ kind: "image", queueCap: 4, ttlSecs: 900, },],);
  expect(body.capabilities.recognition,).toEqual({ barcode: true, ocr: false, },);
});

test("capability surface never carries a URL, credential or storage detail", async () => {
  const res = await makeApp("admin", { probe: async () => richProbe(), },).handle(new Request(URL_PATH,),);
  const text = await res.text();

  expect(text,).not.toContain(SECRET,);
  expect(text,).not.toContain(BASE,);
  expect(text,).not.toContain("/v1/openapi.json",);
  expect(text,).not.toContain("/v1/models",);
});

test("unavailable honkbox reports empty capability values", async () => {
  const res = await makeApp("admin", {
    resolveEndpoint: async () => undefined,
  },).handle(new Request(URL_PATH,),);

  expect(res.status,).toBe(200,);
  const body = await res.json() as {
    capabilities: {
      features: Record<string, boolean>;
      writeFormats: unknown[];
      outputCompression: { min: number; max: number; appliesTo: string; bodyBytes: number };
      queueKinds: unknown[];
      recognition: unknown;
    };
  };

  expect(body.capabilities.features,).toEqual({},);
  expect(body.capabilities.writeFormats,).toEqual([],);
  expect(body.capabilities.outputCompression,).toEqual({
    min: 0,
    max: 0,
    appliesTo: "",
    bodyBytes: 0,
  },);

  expect(body.capabilities.queueKinds,).toEqual([],);
  expect(body.capabilities.recognition,).toBeNull();
});

test("capability projection exports fail closed and validate against the response schema", () => {
  const empty = emptyCapabilitiesView();
  expect(empty,).toEqual({
    features: {},
    writeFormats: [],
    outputCompression: { min: 0, max: 0, appliesTo: "", bodyBytes: 0, },
    queueKinds: [],
    recognition: null,
  },);

  expect(Value.Check(HonkboxCapabilitiesResponse, empty,),).toBe(true,);
  expect(Value.Check(HonkboxCapabilitiesResponse, { ...empty, features: "vision", },),).toBe(false,);
  expect(Value.Check(HonkboxCapabilitiesResponse, {
    ...empty,
    recognition: { barcode: "yes", ocr: false, },
  },),).toBe(false,);

  const failed: HonkboxProbeResult = { ok: false, reason: "unreachable", detail: "down", };
  expect(capabilitiesView(failed,),).toEqual(empty,);

  const projected = capabilitiesView(richProbe(),);
  expect(Value.Check(HonkboxCapabilitiesResponse, projected,),).toBe(true,);
  expect(projected.features.vision,).toBe(true,);
  expect(projected.features.signedUrls,).toBe(false,);
  expect(projected.recognition,).toEqual({ barcode: true, ocr: false, },);
});

test("live queue/warnings/memory reads surface in the status view", async () => {
  const app = makeApp("admin", {
    fetchLive: async () => ({
      queue: {
        live: true,
        reason: null,
        gpuSlots: 1,
        queued: 2,
        queueWaitSecs: 45,
        jobs: [],
        capacities: null,
        committed: null,
        perKind: [],
      },
      warnings: { live: true, reason: null, warnings: [{ code: "config", source: "config", message: "careful", },], },
      memory: {
        live: false,
        reason: "unreachable",
        residentSlugs: [],
        llmMaxLoaded: null,
        llmTtlSecs: null,
        gpuSlotBusy: null,
        vramBudgetBytes: null,
        vramCommittedBytes: null,
        vramHeadroomBytes: null,
        oomNearMisses: null,
        prefixCount: 0,
      },
    }),
  },);

  const res = await app.handle(new Request(URL_PATH,),);
  expect(res.status,).toBe(200,);
  const body = await res.json() as Record<string, any>;
  expect(body.live.queue.live,).toBe(true,);
  expect(body.live.queue.queued,).toBe(2,);
  expect(body.live.warnings.warnings[0].message,).toBe("careful",);
  expect(body.live.memory.live,).toBe(false,);
  expect(body.live.memory.reason,).toBe("unreachable",);
});
