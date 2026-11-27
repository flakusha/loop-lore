// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Typed OpenSCAD submit, capability gate and wire-validation tests. */

import { afterEach, describe, expect, test, } from "bun:test";
import {
  type HonkboxProbeSuccess,
  isHonkboxFeatureEnabled,
  parseHonkboxCapabilities,
} from "./capabilities";
import {
  HonkboxOpenScadConflictError,
  type OpenScadJobCompletion,
  type OpenScadJobRequest,
  submitHonkboxOpenScadJob,
  validateHonkboxOpenScadRequest,
} from "./openscad";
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

interface CapabilitiesFixture {
  readonly [key: string]: unknown;
  readonly features: Record<string, unknown>;
  openscad_limits?: Record<string, unknown>;
  readonly external_tools: { readonly tools: Record<string, unknown>[] };
}

function capabilitiesDoc(): CapabilitiesFixture {
  return {
    api_version: "v1",
    server: { name: "honkbox", version: "0.9.0", },
    features: {
      vision: { built: false, models: 0, },
      controlnet: { available: false, models: 0, },
      jobs: true,
      openscad: true,
    },
    formats: { read: [], write: [], limits: {}, },
    auth: { mode: "bearer", },
    queue: { gpu_slots: 0, queue_wait_secs: 0, retry_after_secs: 0, kinds: [], },
    openscad_limits: {
      max_output_bytes: 1_048_576,
      default_timeout_secs: 30,
      max_timeout_secs: 120,
      min_dimension_mm: 0.1,
      max_dimension_mm: 250,
      min_segments: 3,
      max_segments: 128,
    },
    external_tools: {
      tools: [{
        id: "openscad",
        version: "2021.01",
        capabilities: ["parametric_mesh",],
        devices: [],
        available: true,
      },],
    },
    openapi: "/v1/openapi.json",
    models: "/v1/models",
  };
}

function liveProbe(doc = capabilitiesDoc(),): HonkboxProbeSuccess {
  const parsed = parseHonkboxCapabilities(doc,);
  if (!parsed.ok) { throw new Error(parsed.error,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 0, };
}

function options(probe = liveProbe(),) {
  return {
    probe,
    config: honkboxCustomProviderConfig({
      baseUrl: "http://127.0.0.1:9010/v1///",
      model: "unused",
      apiKey: SECRET,
    },),
  };
}

function boxRequest(): OpenScadJobRequest {
  return {
    manifest: 1,
    prop: { kind: "box", width_mm: 10, depth_mm: 20, height_mm: 30, },
    engine: { openscad_version: "2021.01", },
    output: { max_bytes: 100_000, },
  };
}

function cylinderRequest(): OpenScadJobRequest {
  return {
    manifest: 1,
    prop: { kind: "cylinder", diameter_mm: 12, height_mm: 40, segments: 32, },
    engine: { openscad_version: "2021.01", },
    output: { max_bytes: 100_000, },
    timeout_secs: 60,
  };
}

function mockFetch(handler: (url: string, init?: RequestInit,) => Response,): void {
  globalThis.fetch =
    (async (url: string | URL | Request, init?: RequestInit,) =>
      handler(String(url,), init,)) as unknown as typeof fetch;
}

async function rejection(promise: Promise<unknown>,): Promise<unknown> {
  return await promise.then(() => undefined, (error: unknown,) => error,);
}

describe("OpenSCAD capabilities and gate", () => {
  test("parses the feature flag and advertised limits", () => {
    const probe = liveProbe();
    expect(isHonkboxFeatureEnabled(probe, "openscad",),).toBe(true,);
    expect(probe.ok && probe.capabilities.openscadLimits,).toEqual({
      maxOutputBytes: 1_048_576,
      defaultTimeoutSecs: 30,
      maxTimeoutSecs: 120,
      minDimensionMm: 0.1,
      maxDimensionMm: 250,
      minSegments: 3,
      maxSegments: 128,
    },);
  });

  test("fails closed without every required capability", () => {
    const mutations: ReadonlyArray<(doc: CapabilitiesFixture,) => void> = [
      (doc,) => {
        doc.features.jobs = false;
      },
      (doc,) => {
        doc.features.openscad = false;
      },
      (doc,) => {
        delete doc.openscad_limits;
      },
      (doc,) => {
        delete doc.openscad_limits?.min_dimension_mm;
      },
      (doc,) => {
        delete doc.openscad_limits?.min_segments;
      },
      (doc,) => {
        doc.external_tools.tools[0]!.available = false;
      },
      (doc,) => {
        doc.external_tools.tools[0]!.capabilities = [];
      },
      (doc,) => {
        delete doc.external_tools.tools[0]!.version;
      },
    ];

    for (const mutate of mutations) {
      const doc = capabilitiesDoc();
      mutate(doc,);
      expect(validateHonkboxOpenScadRequest(liveProbe(doc,), boxRequest(),).ok,).toBe(false,);
    }

    const supported = liveProbe();
    expect(validateHonkboxOpenScadRequest({ ...supported, supported: false, }, boxRequest(),).ok,).toBe(false,);
    expect(validateHonkboxOpenScadRequest(undefined, boxRequest(),).ok,).toBe(false,);
  });

  test("submit performs no I/O when the tool gate fails", async () => {
    let calls = 0;
    mockFetch(() => {
      calls += 1;
      return new Response("{}", { status: 202, },);
    },);

    const doc = capabilitiesDoc();
    doc.features.openscad = false;

    const failure = await rejection(submitHonkboxOpenScadJob(options(liveProbe(doc,),), boxRequest(),),);
    expect(failure,).toBeInstanceOf(HonkboxCapabilityUnavailableError,);
    expect(calls,).toBe(0,);
  });

  test("requires the exact advertised OpenSCAD version", () => {
    const request = boxRequest();
    const changed = { ...request, engine: { openscad_version: "2021.02", }, };
    expect(validateHonkboxOpenScadRequest(liveProbe(), changed,).ok,).toBe(false,);
  });
});

describe("OpenSCAD request validation", () => {
  test("accepts box and cylinder requests at the advertised inclusive limits", () => {
    const box: OpenScadJobRequest = {
      ...boxRequest(),
      prop: { kind: "box", width_mm: 250, depth_mm: 250, height_mm: 250, },
      output: { max_bytes: 1_048_576, },
      timeout_secs: 120,
    };

    const cylinder: OpenScadJobRequest = {
      ...cylinderRequest(),
      prop: { kind: "cylinder", diameter_mm: 250, height_mm: 250, segments: 128, },
    };

    for (const request of [box, cylinder,]) {
      const validated = validateHonkboxOpenScadRequest(liveProbe(), request,);
      expect(validated,).toEqual({ ok: true, request, },);
    }
  });

  test("rejects unknown tags and caller-controlled executable fields", () => {
    const request = boxRequest();
    const invalid: unknown[] = [
      { ...request, prop: { ...request.prop, kind: "sphere", }, },
      { ...request, prop: { ...request.prop, scad: "cube(1);", }, },
      { ...request, scad: "cube(1);", },
      { ...request, path: "/tmp/out.stl", },
      { ...request, argv: ["--export-format", "stl",], },
      { ...request, engine: { ...request.engine, binary: "/usr/bin/openscad", }, },
      { ...request, output: { ...request.output, format: "obj", }, },
    ];

    for (const value of invalid) {
      expect(validateHonkboxOpenScadRequest(liveProbe(), value,).ok,).toBe(false,);
    }
  });

  test("rejects invalid manifests, dimensions, segments, output and timeout", () => {
    const request = boxRequest();
    const invalid: unknown[] = [
      { ...request, manifest: 2, },
      { ...request, prop: { ...request.prop, width_mm: 0, }, },
      { ...request, prop: { ...request.prop, width_mm: 0.05, }, },
      { ...request, prop: { ...request.prop, depth_mm: -1, }, },
      { ...request, prop: { ...request.prop, height_mm: Number.NaN, }, },
      { ...request, prop: { ...request.prop, height_mm: Number.POSITIVE_INFINITY, }, },
      { ...request, prop: { ...request.prop, width_mm: 251, }, },
      { ...cylinderRequest(), prop: { kind: "cylinder", diameter_mm: 12, height_mm: 40, segments: 2, }, },
      { ...cylinderRequest(), prop: { kind: "cylinder", diameter_mm: 12, height_mm: 40, segments: 3.5, }, },
      { ...cylinderRequest(), prop: { kind: "cylinder", diameter_mm: 12, height_mm: 40, segments: 129, }, },
      { ...request, output: { max_bytes: 0, }, },
      { ...request, output: { max_bytes: 1.5, }, },
      { ...request, output: { max_bytes: 1_048_577, }, },
      { ...request, timeout_secs: 0, },
      { ...request, timeout_secs: 1.5, },
      { ...request, timeout_secs: 121, },
    ];

    for (const value of invalid) {
      expect(validateHonkboxOpenScadRequest(liveProbe(), value,).ok,).toBe(false,);
    }
  });
});

describe("OpenSCAD submit", () => {
  test("POSTs canonical JSON with auth and optional Idempotency-Key; parses 202", async () => {
    const request = cylinderRequest();
    mockFetch((url, init,) => {
      expect(url,).toBe("http://127.0.0.1:9010/v1/jobs/openscad",);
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

    await expect(submitHonkboxOpenScadJob(options(), request, { idempotencyKey: "retry-1", },),).resolves.toEqual({
      job_id: "job_123",
      status: "queued",
      bundle: "bundle_1",
    },);
  });

  test("omits an absent idempotency header and accepts no bundle", async () => {
    mockFetch((_url, init,) => {
      expect(new Headers(init?.headers,).get("Idempotency-Key",),).toBeNull();
      return new Response(JSON.stringify({ job_id: "job_124", status: "queued", },), { status: 202, },);
    },);

    await expect(submitHonkboxOpenScadJob(options(), boxRequest(),),).resolves.toEqual({
      job_id: "job_124",
      status: "queued",
    },);
  });

  test("rejects invalid idempotency keys before I/O", async () => {
    let calls = 0;
    mockFetch(() => {
      calls += 1;
      return new Response("{}", { status: 202, },);
    },);

    for (const idempotencyKey of ["", "x".repeat(129,), "bad\r\nkey",]) {
      const failure = await rejection(
        submitHonkboxOpenScadJob(options(), boxRequest(), { idempotencyKey, },),
      );

      expect(failure,).toBeInstanceOf(HonkboxCapabilityUnavailableError,);
    }

    expect(calls,).toBe(0,);
  });

  test("rejects non-202 and malformed acceptance responses", async () => {
    const responses = [
      new Response(JSON.stringify({ job_id: "job_1", status: "queued", },), { status: 200, },),
      new Response(JSON.stringify({ job_id: "job_1", status: "running", },), { status: 202, },),
      new Response(JSON.stringify({ status: "queued", },), { status: 202, },),
      new Response(JSON.stringify({ job_id: "job_1", status: "queued", bundle: "", },), { status: 202, },),
    ];

    for (const response of responses) {
      mockFetch(() => response);
      const failure = await rejection(submitHonkboxOpenScadJob(options(), boxRequest(),),);
      expect(failure,).toBeInstanceOf(HonkboxCapabilityUnavailableError,);
    }
  });

  test("maps 401 and 403 to existing auth errors without echoing the key", async () => {
    for (
      const [status, ErrorType,] of [
        [401, HonkboxAuthError,],
        [403, HonkboxScopeError,],
      ] as const
    ) {
      mockFetch(() =>
        new Response(
          JSON.stringify({
            error: { message: status === 401 ? "invalid_api_key" : "missing scope", },
          },),
          { status, },
        )
      );

      const failure = await rejection(submitHonkboxOpenScadJob(options(), boxRequest(),),);
      expect(failure,).toBeInstanceOf(ErrorType,);
      expect((failure as Error).message,).toContain(String(status,),);
      expect((failure as Error).message,).not.toContain(SECRET,);
    }
  });

  test("preserves typed 409 conflicts and other producer refusal reasons", async () => {
    mockFetch(() =>
      new Response(JSON.stringify({ error: { message: "openscad_idempotency_conflict", }, },), {
        status: 409,
        headers: { "content-type": "application/json", },
      },)
    );

    const conflict = await rejection(submitHonkboxOpenScadJob(options(), boxRequest(),),);
    expect(conflict,).toBeInstanceOf(HonkboxOpenScadConflictError,);
    expect((conflict as Error).message,).toContain("openscad_idempotency_conflict",);

    mockFetch(() =>
      new Response(JSON.stringify({ error: { message: "openscad_output_too_large", }, },), {
        status: 422,
        headers: { "content-type": "application/json", },
      },)
    );

    const refused = await rejection(submitHonkboxOpenScadJob(options(), boxRequest(),),);
    expect(refused,).toBeInstanceOf(HonkboxCapabilityUnavailableError,);
    expect((refused as Error).message,).toContain("openscad_output_too_large",);
  });
});

test("completion type remains a closed path-free manifest shape", () => {
  const completion: OpenScadJobCompletion = {
    manifest: 1,
    openscad_version: "2021.01",
    recipe_version: "openscad-prop-v1",
    recipe_sha256: "a".repeat(64,),
    job: { prop: boxRequest().prop, },
    artifacts: [{
      name: "output.stl",
      kind: "stl",
      bytes: 1_024,
      sha256: "b".repeat(64,),
      artifact_id: "artifact_1",
    },],
    warnings: [],
    stats: { triangles: 12, min_mm: [0, 0, 0,], max_mm: [10, 20, 30,], },
  };

  expect(completion.artifacts[0]?.name,).toBe("output.stl",);
});
