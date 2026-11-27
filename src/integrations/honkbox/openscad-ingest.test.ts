// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for verified OpenSCAD completion-manifest ingest. */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { createHash, } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, } from "node:fs";
import { join, resolve, } from "node:path";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { HonkboxArtifactValidationError, } from "./artifacts";
import { type HonkboxProbeSuccess, parseHonkboxCapabilities, } from "./capabilities";
import type {
  OpenScadJobAccepted,
  OpenScadJobCompletion,
  OpenScadJobRequest,
} from "./openscad";
import {
  fetchHonkboxOpenScadManifest,
  HonkboxOpenScadManifestError,
  ingestHonkboxOpenScadJobResult,
  type IngestHonkboxOpenScadJobResultOutcome,
} from "./openscad-ingest";

const originalFetch = globalThis.fetch;
const BASE_URL = "http://127.0.0.1:9010/v1";
const JOB_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const REGISTRY_JOB_ID = `job_${JOB_ID}`;
const ARTIFACT_ID = "openscad-stl-artifact";
const STL_BYTES = Buffer.from("solid fixture\nendsolid fixture\n",);
const STL_SHA256 = createHash("sha256",).update(STL_BYTES,).digest("hex",);
const SIGNATURE = "a".repeat(64,);
const SANDBOX_ROOT = resolve(import.meta.dir, "../../../.tmp",);

mkdirSync(SANDBOX_ROOT, { recursive: true, },);
const REQUEST: OpenScadJobRequest = {
  manifest: 1,
  prop: { kind: "box", width_mm: 20, depth_mm: 10, height_mm: 5, },
  engine: { openscad_version: "2021.01", },
  output: { max_bytes: 1024, },
};

const ACCEPTED: OpenScadJobAccepted = { job_id: REGISTRY_JOB_ID, status: "queued", bundle: JOB_ID, };
const CLIENT = { baseUrl: BASE_URL, apiKey: "secret", maxBytes: 1024, };

/** @param sha256 - artifact digest
 * @param bytes - artifact size
 * @returns a producer-shaped completion fixture
 */
function completion(sha256 = STL_SHA256, bytes = STL_BYTES.length,): OpenScadJobCompletion {
  return {
    manifest: 1,
    openscad_version: REQUEST.engine.openscad_version,
    recipe_version: "openscad-prop-v1",
    recipe_sha256: "b".repeat(64,),
    job: { prop: { ...REQUEST.prop, }, },
    artifacts: [{
      name: "output.stl",
      kind: "stl",
      bytes,
      sha256,
      artifact_id: ARTIFACT_ID,
    },],
    warnings: [],
    stats: { triangles: 12, min_mm: [0, 0, 0,], max_mm: [20, 10, 5,], },
  };
}

/** @param expires - signed URL expiry
 * @returns the provider's relative signed manifest URL
 */
function manifestUrl(expires = Math.floor(Date.now() / 1000,) + 60,): string {
  return `/v1/jobs/${JOB_ID}/content/manifest.json?expires=${String(expires,)}&sig=${SIGNATURE}&scope=read`;
}

/** @param value - JSON response body
 * @returns a JSON Response
 */
function json(value: unknown,): Response {
  return new Response(JSON.stringify(value,), { headers: { "content-type": "application/json", }, },);
}

/** Swap global fetch for one test and always restore it.
 * @param handler - URL and request handler
 * @param fn - test body
 * @returns {void}
 */
async function withFetch(
  handler: (url: string, init?: RequestInit,) => Response | Promise<Response>,
  fn: () => Promise<void>,
): Promise<void> {
  globalThis.fetch =
    (async (url: string | URL | Request, init?: RequestInit,) => handler(String(url,), init,)) as typeof fetch;

  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/** Probe with the generic artifact ingest prerequisites. */
function deliveryProbe(): HonkboxProbeSuccess {
  const parsed = parseHonkboxCapabilities({
    api_version: "v1",
    features: { artifact_delivery: true, },
    storage: { data_dir_present: true, },
    openapi: "/v1/openapi.json",
    models: "/v1/models",
  },);

  if (!parsed.ok) { throw new Error("delivery probe fixture did not parse",); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 1, };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
},);

describe("fetchHonkboxOpenScadManifest", () => {
  test("mints manifest content and returns the strict verified completion", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const expires = Math.floor(Date.now() / 1000,) + 60;
    await withFetch(async (url, init,) => {
      calls.push({ url, init, },);
      if (url.endsWith("/content-urls",)) { return json({ url: manifestUrl(expires,), expires_unix: expires, },); }
      return json(completion(),);
    }, async () => {
      const result = await fetchHonkboxOpenScadManifest(CLIENT, ACCEPTED, REQUEST,);
      expect(result,).toEqual(completion(),);
      expect(calls,).toHaveLength(2,);
      expect(calls[0]?.url,).toBe(`${BASE_URL}/content-urls`,);
      expect(calls[0]?.init?.method,).toBe("POST",);
      expect(calls[0]?.init?.body,).toBe(JSON.stringify({ job_id: JOB_ID, content_name: "manifest.json", },),);
      expect(new Headers(calls[0]?.init?.headers,).get("authorization",),).toBe("Bearer secret",);
      expect(calls[0]?.init?.redirect,).toBe("error",);
      expect(calls[1]?.url,).toBe(`http://127.0.0.1:9010${manifestUrl(expires,)}`,);
      expect(new Headers(calls[1]?.init?.headers,).has("authorization",),).toBe(false,);
      expect(calls[1]?.init?.redirect,).toBe("error",);
    },);
  });

  test("requires the accepted bundle before any manifest I/O", async () => {
    let calls = 0;
    await withFetch(async () => {
      calls += 1;
      return json({},);
    }, async () => {
      const accepted: OpenScadJobAccepted = { job_id: REGISTRY_JOB_ID, status: "queued", };
      await expect(fetchHonkboxOpenScadManifest(CLIENT, accepted, REQUEST,),)
        .rejects.toThrow("bundle id",);

      expect(calls,).toBe(0,);
    },);
  });

  test.each([
    ["absolute external URL", "https://evil.invalid/v1/jobs/x/content/manifest.json?expires=1&sig=a&scope=read",],
    ["protocol-relative URL", "//evil.invalid/v1/jobs/x/content/manifest.json?expires=1&sig=a&scope=read",],
    ["different content", `/v1/jobs/${JOB_ID}/content/output.stl?expires=1&sig=${SIGNATURE}&scope=read`,],
    [
      "different job",
      `/v1/jobs/01ARZ3NDEKTSV4RRFFQ69G5FAW/content/manifest.json?expires=1&sig=${SIGNATURE}&scope=read`,
    ],
    ["unsigned URL", `/v1/jobs/${JOB_ID}/content/manifest.json`,],
    ["short signature", `/v1/jobs/${JOB_ID}/content/manifest.json?expires=1&sig=abc&scope=read`,],
    ["wrong scope", `/v1/jobs/${JOB_ID}/content/manifest.json?expires=1&sig=${SIGNATURE}&scope=write`,],
    ["extra query field", `/v1/jobs/${JOB_ID}/content/manifest.json?expires=1&sig=${SIGNATURE}&scope=read&x=1`,],
    ["fragment", `/v1/jobs/${JOB_ID}/content/manifest.json?expires=1&sig=${SIGNATURE}&scope=read#x`,],
  ],)("rejects %s before fetching content", async (_label: string, url: string,) => {
    let calls = 0;
    await withFetch(async () => {
      calls += 1;
      return json({ url, expires_unix: Math.floor(Date.now() / 1000,) + 60, },);
    }, async () => {
      await expect(fetchHonkboxOpenScadManifest(CLIENT, ACCEPTED, REQUEST,),)
        .rejects.toBeInstanceOf(HonkboxOpenScadManifestError,);

      expect(calls,).toBe(1,);
    },);
  },);

  test("rejects expired and inconsistent signed expiry", async () => {
    const now = Math.floor(Date.now() / 1000,);
    for (
      const minted of [
        { url: manifestUrl(now - 1,), expires_unix: now - 1, },
        { url: manifestUrl(now + 60,), expires_unix: now + 120, },
      ]
    ) {
      await withFetch(async () => json(minted,), async () => {
        await expect(fetchHonkboxOpenScadManifest(CLIENT, ACCEPTED, REQUEST,),)
          .rejects.toBeInstanceOf(HonkboxOpenScadManifestError,);
      },);
    }
  });

  test("disabled signed-content route and rejected signature fail closed", async () => {
    await withFetch(async () => new Response("disabled", { status: 403, },), async () => {
      await expect(fetchHonkboxOpenScadManifest(CLIENT, ACCEPTED, REQUEST,),)
        .rejects.toThrow("content-url request failed",);
    },);

    let calls = 0;
    const expires = Math.floor(Date.now() / 1000,) + 60;
    await withFetch(async () => {
      calls += 1;
      return calls === 1
        ? json({ url: manifestUrl(expires,), expires_unix: expires, },)
        : new Response("bad signature", { status: 401, },);
    }, async () => {
      await expect(fetchHonkboxOpenScadManifest(CLIENT, ACCEPTED, REQUEST,),)
        .rejects.toThrow("manifest fetch failed",);

      expect(calls,).toBe(2,);
    },);
  });

  test("rejects an oversized manifest response", async () => {
    const expires = Math.floor(Date.now() / 1000,) + 60;
    let calls = 0;
    await withFetch(async () => {
      calls += 1;
      return calls === 1
        ? json({ url: manifestUrl(expires,), expires_unix: expires, },)
        : new Response("x", { headers: { "content-length": "70000", }, },);
    }, async () => {
      await expect(fetchHonkboxOpenScadManifest(CLIENT, ACCEPTED, REQUEST,),)
        .rejects.toThrow("manifest fetch failed",);

      expect(calls,).toBe(2,);
    },);
  });

  test.each([
    ["unknown root field", (value: OpenScadJobCompletion,) => ({ ...value, extra: true, }),],
    ["unknown prop field", (value: OpenScadJobCompletion,) => ({
      ...value,
      job: { prop: { ...value.job.prop, extra: true, }, },
    }),],
    ["invalid recipe hash", (value: OpenScadJobCompletion,) => ({ ...value, recipe_sha256: "not-a-hash", }),],
    ["invalid stats", (value: OpenScadJobCompletion,) => ({
      ...value,
      stats: { ...value.stats, extra: true, },
    }),],
    ["unknown artifact field", (value: OpenScadJobCompletion,) => ({
      ...value,
      artifacts: value.artifacts.map((artifact,) => ({ ...artifact, extra: true, })),
    }),],
    ["zero artifact bytes", (value: OpenScadJobCompletion,) => ({
      ...value,
      artifacts: value.artifacts.map((artifact,) => ({ ...artifact, bytes: 0, })),
    }),],
    ["zero triangle count", (value: OpenScadJobCompletion,) => ({
      ...value,
      stats: { ...value.stats, triangles: 0, },
    }),],
    ["inverted geometry bounds", (value: OpenScadJobCompletion,) => ({
      ...value,
      stats: { ...value.stats, min_mm: [21, 0, 0,], },
    }),],
  ],)("rejects strict-shape violation: %s", async (
    _label: string,
    mutate: (value: OpenScadJobCompletion,) => unknown,
  ) => {
    const value = mutate(completion(),);
    const expires = Math.floor(Date.now() / 1000,) + 60;
    await withFetch(async (url,) =>
      url.endsWith("/content-urls",)
        ? json({ url: manifestUrl(expires,), expires_unix: expires, },)
        : json(value,), async () => {
      await expect(fetchHonkboxOpenScadManifest(CLIENT, ACCEPTED, REQUEST,),)
        .rejects.toBeInstanceOf(HonkboxOpenScadManifestError,);
    },);
  },);
});

describe("ingestHonkboxOpenScadJobResult", () => {
  let fixture: TestDb;
  let ownerId: string;
  let uploadDir: string;

  beforeAll(async () => {
    fixture = await createTestDb();
    await insertUsers(fixture.db, "openscad-owner", "OpenSCAD Owner",);
    ownerId = (await fixture.db.selectFrom("users",).select("id",).where(
      "username",
      "=",
      "openscad-owner",
    ).executeTakeFirstOrThrow()).id;
  },);

  afterAll(async () => {
    await destroyTestDb(fixture,);
  },);

  beforeEach(() => {
    uploadDir = mkdtempSync(join(SANDBOX_ROOT, "openscad-ingest-",),);
  },);

  afterEach(() => {
    rmSync(uploadDir, { recursive: true, force: true, },);
  },);

  /** Run the real generic asset ingest against a fake provider.
   * @param manifest - provider manifest response
   * @returns the ingest result or error, plus requested URLs
   */
  async function runIngest(
    manifest: unknown,
    fixtureOptions: { contentType?: string; request?: OpenScadJobRequest },
  ) {
    const urls: string[] = [];
    const ranges: string[] = [];
    const frame = {
      event: "job_result",
      id: JOB_ID,
      artifact_id: ARTIFACT_ID,
      size_bytes: STL_BYTES.length,
      sha256: STL_SHA256,
    };

    let result: IngestHonkboxOpenScadJobResultOutcome | undefined;
    let error: unknown;
    await withFetch(async (url, init,) => {
      urls.push(url,);
      if (url.includes("/artifacts/",)) {
        ranges.push(new Headers(init?.headers,).get("range",) ?? "",);
        return new Response(STL_BYTES, {
          headers: {
            "content-type": fixtureOptions?.contentType ?? "model/stl",
            "content-range": `bytes 0-${String(STL_BYTES.length - 1,)}/${String(STL_BYTES.length,)}`,
          },
        },);
      }

      if (url.endsWith("/content-urls",)) {
        const expires = Math.floor(Date.now() / 1000,) + 60;
        return json({ url: manifestUrl(expires,), expires_unix: expires, },);
      }

      if (url.includes("/content/manifest.json",)) { return json(manifest,); }
      throw new Error(`unexpected fetch ${url}`,);
    }, async () => {
      try {
        result = await ingestHonkboxOpenScadJobResult(
          {
            baseUrl: BASE_URL,
            probe: deliveryProbe(),
            events: new Response(`event: job_result\ndata: ${JSON.stringify(frame,)}\n\n`,),
            jobId: JOB_ID,
            database: fixture.db,
            uploadDir,
            ownerId,
            links: [],
            listJobs: async () => [],
          },
          ACCEPTED,
          fixtureOptions?.request ?? REQUEST,
        );
      } catch (caught) {
        error = caught;
      }
    },);

    return { result, error, urls, ranges, };
  }

  /** @returns persisted asset count for this owner */
  async function assetCount(): Promise<number> {
    const row = await fixture.db.selectFrom("assets",).select(({ fn, },) => fn.countAll<number>().as("count",))
      .where("owner_id", "=", ownerId,).executeTakeFirstOrThrow();

    return Number(row.count,);
  }

  test("returns the generic model asset outcome plus verified completion", async () => {
    const { result, error, urls, } = await runIngest(completion(), {},);
    expect(error,).toBeUndefined();
    expect(result?.ok,).toBe(true,);
    if (!result?.ok) { throw new Error("valid OpenSCAD ingest did not succeed",); }
    expect(result.outcome.asset.asset_type,).toBe("model",);
    expect(result.outcome.asset.filename,).toBe(`${STL_SHA256}.stl`,);
    expect(result.outcome.artifactId,).toBe(ARTIFACT_ID,);
    expect(result.completion,).toEqual(completion(),);
    expect(urls.filter((url,) => url.includes("/artifacts/",)),).toHaveLength(1,);
    expect(urls.filter((url,) => url.endsWith("/content-urls",)),).toHaveLength(1,);
  });

  test("enforces the requested output cap before asset creation", async () => {
    const before = await assetCount();
    const request: OpenScadJobRequest = {
      ...REQUEST,
      output: { max_bytes: STL_BYTES.length - 1, },
    };

    const { result, error, } = await runIngest(completion(), { request, },);
    expect(result,).toBeUndefined();
    expect(error,).toBeInstanceOf(HonkboxArtifactValidationError,);
    expect(await assetCount(),).toBe(before,);
  });

  test.each([Number.NaN, Number.POSITIVE_INFINITY,],)(
    "uses the advertised cap for non-finite request max_bytes %s",
    async (_maxBytes,) => {
      const request: OpenScadJobRequest = { ...REQUEST, output: { max_bytes: _maxBytes, }, };
      const { result, error, ranges, } = await runIngest(completion(), { request, },);
      expect(error,).toBeUndefined();
      expect(result?.ok,).toBe(true,);
      expect(ranges,).toEqual(["bytes=0-67108863",],);
    },
  );

  test("rejects an ingested MIME type that is not the manifest STL", async () => {
    const { result, error, } = await runIngest(completion(), { contentType: "model/gltf-binary", },);
    expect(result,).toBeUndefined();
    expect(error,).toBeInstanceOf(HonkboxOpenScadManifestError,);
    expect((error as Error).message,).toContain("STL",);
  });

  test.each([
    ["schema", (value: OpenScadJobCompletion,) => ({ ...value, manifest: 2, }),],
    ["recipe", (value: OpenScadJobCompletion,) => ({ ...value, recipe_version: "openscad-prop-v2", }),],
    ["version", (value: OpenScadJobCompletion,) => ({ ...value, openscad_version: "2099.01", }),],
    ["prop", (value: OpenScadJobCompletion,) => ({
      ...value,
      job: {
        prop: value.job.prop.kind === "box"
          ? { ...value.job.prop, width_mm: 99, }
          : value.job.prop,
      },
    }),],
    ["missing artifact", (value: OpenScadJobCompletion,) => ({ ...value, artifacts: [], }),],
    ["artifact name", (value: OpenScadJobCompletion,) => ({
      ...value,
      artifacts: value.artifacts.map((artifact,) => ({ ...artifact, name: "output.glb", })),
    }),],
    ["artifact kind", (value: OpenScadJobCompletion,) => ({
      ...value,
      artifacts: value.artifacts.map((artifact,) => ({ ...artifact, kind: "glb", })),
    }),],
    ["artifact id", (value: OpenScadJobCompletion,) => ({
      ...value,
      artifacts: value.artifacts.map((artifact,) => ({ ...artifact, artifact_id: "other", })),
    }),],
    ["artifact bytes", (value: OpenScadJobCompletion,) => ({
      ...value,
      artifacts: value.artifacts.map((artifact,) => ({ ...artifact, bytes: artifact.bytes + 1, })),
    }),],
    ["artifact hash", (value: OpenScadJobCompletion,) => ({
      ...value,
      artifacts: value.artifacts.map((artifact,) => ({ ...artifact, sha256: "0".repeat(64,), })),
    }),],
  ],)("fails closed after asset ingest on mismatched %s", async (
    _label: string,
    mutate: (value: OpenScadJobCompletion,) => unknown,
  ) => {
    const before = await assetCount();
    const { result, error, urls, } = await runIngest(mutate(completion(),), {},);
    expect(result,).toBeUndefined();
    expect(error,).toBeInstanceOf(HonkboxOpenScadManifestError,);
    expect(await assetCount(),).toBe(before + 1,);
    expect(urls.filter((url,) => url.includes("/artifacts/",)),).toHaveLength(1,);
    expect(urls.filter((url,) => url.endsWith("/content-urls",)),).toHaveLength(1,);
  },);
});
