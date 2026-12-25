// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Gated honkbox Blender submit and mesh-reroute tests. Each test owns a
 * unique fake port/base URL and restores globalThis.fetch; no real sockets. */

import { afterEach, describe, expect, test, } from "bun:test";
import {
  type BlenderJobRequest,
  HONKBOX_BLENDER_JOB_PATH,
  HONKBOX_BLENDER_TOOL_CAPABILITY,
  HONKBOX_BLENDER_TOOL_ID,
  HONKBOX_MESH_REROUTE_PATH,
  HonkboxBlenderUnavailableError,
  submitHonkboxBlenderJob,
  submitHonkboxMeshReroute,
} from "./blender";
import { type HonkboxProbeSuccess, parseHonkboxCapabilities, } from "./capabilities";
import {
  HonkboxAuthError,
  HonkboxCapabilityUnavailableError,
  HonkboxScopeError,
} from "./provider";
import { honkboxCustomProviderConfig, } from "./provider-config";

const SECRET = "test-key-abc123";
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
},);

const PORT_BASE = 20_000 + (process.pid % 10_000);
let portSeq = 0;
function nextPort(): number {
  portSeq += 1;
  return PORT_BASE + portSeq;
}

interface CapsDoc {
  readonly [key: string]: unknown;
  readonly features: Record<string, unknown>;
  readonly external_tools: { readonly tools: Record<string, unknown>[] };
  readonly mesh: Record<string, unknown>;
  readonly storage: Record<string, unknown>;
}

function capabilitiesDoc(): CapsDoc {
  return {
    api_version: "v1",
    server: { name: "honkbox", version: "0.9.0", },
    features: { jobs: true, blender: true, artifact_delivery: true, },
    mesh: { enabled: true, },
    storage: { data_dir_present: true, },
    formats: { read: [], write: [], limits: { body_bytes: 1_048_576, }, },
    external_tools: {
      tools: [{
        id: "blender",
        version: "4.5.15",
        capabilities: ["render",],
        devices: [],
        available: true,
      },],
    },
    openapi: "/v1/openapi.json",
    models: "/v1/models",
  };
}

function liveProbe(mutate?: (doc: CapsDoc,) => void,): HonkboxProbeSuccess {
  const doc = capabilitiesDoc();
  mutate?.(doc,);
  const parsed = parseHonkboxCapabilities(doc,);
  if (!parsed.ok) { throw new Error(parsed.error,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 0, };
}

function options(port: number, probe?: HonkboxProbeSuccess | null,) {
  return {
    probe: probe === null ? undefined : probe ?? liveProbe(),
    config: honkboxCustomProviderConfig({
      baseUrl: `http://127.0.0.1:${String(port,)}/v1///`,
      model: "unused",
      apiKey: SECRET,
    },),
  };
}

function mock(
  port: number,
  handler: (url: string, init?: RequestInit,) => Response,
): void {
  const prefix = `http://127.0.0.1:${String(port,)}/v1`;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit,) => {
    const target = String(url,);
    if (!target.startsWith(`${prefix}/`,)) {
      throw new Error(`unexpected honkbox URL ${target}`,);
    }

    return handler(target, init,);
  }) as typeof fetch;
}

async function rejection(promise: Promise<unknown>,): Promise<unknown> {
  return await promise.then(() => undefined, (error: unknown,) => error,);
}

function blenderRequest(): BlenderJobRequest {
  const sha = "a".repeat(64,);
  return {
    manifest: 1,
    input: { asset_id: sha, format: "glb", sha256: sha, },
    stages: [{ op: "turntable", frames: 4, resolution: 256, }, { op: "export_glb", },],
    engine: { blender_version: "4.5.15", },
    output: { format: "glb", max_bytes: 100_000, },
  };
}

function meshRequest() {
  return {
    model: "mesh-model-a",
    messages: [{ role: "user", content: "hello mesh", },],
  };
}

test("external-tool constants match the advertised honkbox descriptor", () => {
  expect(HONKBOX_BLENDER_TOOL_ID,).toBe("blender",);
  expect(HONKBOX_BLENDER_TOOL_CAPABILITY,).toBe("render",);

  const probe = liveProbe();
  if (!probe.ok) { throw new Error("probe fixture did not parse",); }
  const tool = probe.capabilities.externalTools?.tools.find(
    (entry,) => entry.id === HONKBOX_BLENDER_TOOL_ID,
  );

  expect(tool?.available,).toBe(true,);
  expect(tool?.capabilities,).toContain(HONKBOX_BLENDER_TOOL_CAPABILITY,);
});

describe("honkbox Blender job gate and submit", () => {
  test("fails closed without the external tool, its render capability or job flags", async () => {
    const mutations: ReadonlyArray<(doc: CapsDoc,) => void> = [
      (doc,) => {
        doc.external_tools.tools[0]!.available = false;
      },
      (doc,) => {
        doc.external_tools.tools[0]!.capabilities = [`not-${HONKBOX_BLENDER_TOOL_CAPABILITY}`,];
      },
      (doc,) => {
        doc.external_tools.tools[0]!.id = `not-${HONKBOX_BLENDER_TOOL_ID}`;
      },
      (doc,) => {
        doc.features.blender = false;
      },
      (doc,) => {
        doc.features.jobs = false;
      },
    ];

    for (const mutate of mutations) {
      const port = nextPort();
      let calls = 0;
      mock(port, () => {
        calls += 1;
        return new Response("{}", { status: 202, },);
      },);

      const failure = await rejection(
        submitHonkboxBlenderJob(options(port, liveProbe(mutate,),), blenderRequest(),),
      );

      expect(failure,).toBeInstanceOf(HonkboxBlenderUnavailableError,);
      expect(calls,).toBe(0,);
    }
  });

  test("fails closed with no live probe", async () => {
    const port = nextPort();
    let calls = 0;
    mock(port, () => {
      calls += 1;
      return new Response("{}", { status: 202, },);
    },);

    const failure = await rejection(
      submitHonkboxBlenderJob(options(port, null,), blenderRequest(),),
    );

    expect(failure,).toBeInstanceOf(HonkboxBlenderUnavailableError,);
    expect(calls,).toBe(0,);
  });

  test("POSTs the closed request with auth and optional replay key, then parses 202", async () => {
    const port = nextPort();
    const request = blenderRequest();
    mock(port, (url, init,) => {
      expect(url,).toBe(`http://127.0.0.1:${String(port,)}/v1${HONKBOX_BLENDER_JOB_PATH}`,);
      expect(init?.method,).toBe("POST",);
      const headers = new Headers(init?.headers,);
      expect(headers.get("Content-Type",),).toBe("application/json",);
      expect(headers.get("Authorization",),).toBe(`Bearer ${SECRET}`,);
      expect(headers.get("Idempotency-Key",),).toBe("retry-1",);
      expect(JSON.parse(String(init?.body,),),).toEqual(request,);
      return new Response(JSON.stringify({ job_id: "job_123", status: "queued", bundle: "bundle_1", },), {
        status: 202,
      },);
    },);

    await expect(
      submitHonkboxBlenderJob(options(port,), request, { idempotencyKey: "retry-1", },),
    ).resolves.toEqual({ job_id: "job_123", status: "queued", bundle: "bundle_1", },);
  });

  test("refuses path-bearing digests, wrong format and malformed acceptance", async () => {
    const request = blenderRequest();
    const invalid: unknown[] = [
      { ...request, manifest: 2, },
      { ...request, input: { ...request.input, asset_id: "/tmp/mesh.glb", }, },
      { ...request, input: { ...request.input, sha256: "not-a-digest", }, },
      { ...request, output: { ...request.output, format: "obj", }, },
      { ...request, stages: [], },
      { ...request, input: undefined, },
      { ...request, output: undefined, },
      { ...request, stages: undefined, },
    ];

    const port = nextPort();
    let calls = 0;
    mock(port, () => {
      calls += 1;
      return new Response("{}", { status: 202, },);
    },);

    for (const value of invalid) {
      const failure = await rejection(
        submitHonkboxBlenderJob(options(port,), value as BlenderJobRequest,),
      );

      expect(failure,).toBeInstanceOf(HonkboxBlenderUnavailableError,);
    }

    expect(calls,).toBe(0,);

    const malformed = [
      new Response(JSON.stringify({ job_id: "job_1", status: "running", },), { status: 202, },),
      new Response(JSON.stringify({ status: "queued", },), { status: 202, },),
      new Response(JSON.stringify({ job_id: "job_1", status: "queued", },), { status: 200, },),
    ];

    for (const response of malformed) {
      const badPort = nextPort();
      mock(badPort, () => response,);
      const failure = await rejection(
        submitHonkboxBlenderJob(options(badPort,), blenderRequest(),),
      );

      expect(failure,).toBeInstanceOf(HonkboxCapabilityUnavailableError,);
    }
  });

  test("maps the honkbox error envelope without echoing the credential", async () => {
    const cases = [
      [404, HonkboxBlenderUnavailableError, "blender_route_absent",],
      [401, HonkboxAuthError, "invalid_api_key",],
      [403, HonkboxScopeError, "missing_scope",],
      [409, HonkboxCapabilityUnavailableError, "blender_engine_mismatch",],
    ] as const;

    for (const [status, ErrorType, code,] of cases) {
      const port = nextPort();
      mock(port, () =>
        new Response(JSON.stringify({ error: { message: code, }, },), {
          status,
          headers: { "content-type": "application/json", },
        },),);

      const failure = await rejection(
        submitHonkboxBlenderJob(options(port,), blenderRequest(),),
      );

      expect(failure,).toBeInstanceOf(ErrorType,);
      expect((failure as Error).message,).toContain(code,);
      expect((failure as Error).message,).not.toContain(SECRET,);
    }
  });
});

describe("honkbox mesh reroute", () => {
  test("fails closed when the mesh capability is absent", async () => {
    const port = nextPort();
    let calls = 0;
    mock(port, () => {
      calls += 1;
      return new Response("{}", { status: 200, },);
    },);

    const failure = await rejection(
      submitHonkboxMeshReroute(
        options(
          port,
          liveProbe((doc,) => {
            doc.mesh.enabled = false;
          },),
        ),
        meshRequest(),
      ),
    );

    expect(failure,).toBeInstanceOf(HonkboxBlenderUnavailableError,);
    expect(calls,).toBe(0,);
  });

  test("forwards one turn with hop-by-hop hints and parses the response", async () => {
    const port = nextPort();
    const request = meshRequest();
    mock(port, (url, init,) => {
      expect(url,).toBe(`http://127.0.0.1:${String(port,)}/v1${HONKBOX_MESH_REROUTE_PATH}`,);
      expect(init?.method,).toBe("POST",);
      const headers = new Headers(init?.headers,);
      expect(headers.get("x-mesh-scope",),).toBe("private",);
      expect(headers.get("x-mesh-target",),).toBe("mesh-a,mesh-b",);
      expect(headers.get("x-mesh-exclude",),).toBe("mesh-c",);
      const body = JSON.parse(String(init?.body,),) as Record<string, unknown>;
      expect(body,).toEqual(request,);
      expect(Object.keys(body,),).not.toContain("hints",);
      return new Response(
        JSON.stringify({
          model: "mesh-model-a",
          choices: [{ index: 0, message: { role: "assistant", content: "routed", }, },],
        },),
        { status: 200, },
      );
    },);

    await expect(
      submitHonkboxMeshReroute(options(port,), request, {
        hints: { scope: "private", target: ["mesh-a", "mesh-b",], exclude: ["mesh-c",], },
      },),
    ).resolves.toEqual({ status: 200, content: "routed", model: "mesh-model-a", },);
  });

  test("maps error envelopes and malformed success bodies", async () => {
    const errPort = nextPort();
    mock(errPort, () =>
      new Response(JSON.stringify({ error: { message: "mesh_upstream_unavailable", }, },), {
        status: 502,
        headers: { "content-type": "application/json", },
      },),);

    const failure = await rejection(
      submitHonkboxMeshReroute(options(errPort,), meshRequest(),),
    );

    expect(failure,).toBeInstanceOf(HonkboxCapabilityUnavailableError,);
    expect((failure as Error).message,).toContain("mesh_upstream_unavailable",);

    const badPort = nextPort();
    mock(badPort, () => new Response(JSON.stringify({ choices: [], },), { status: 200, },),);
    const malformed = await rejection(
      submitHonkboxMeshReroute(options(badPort,), meshRequest(),),
    );

    expect(malformed,).toBeInstanceOf(HonkboxCapabilityUnavailableError,);
  });
});
