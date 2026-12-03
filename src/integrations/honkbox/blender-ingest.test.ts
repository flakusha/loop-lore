// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Blender artifact selection and staged-download tests. Each test owns a
 * unique fake port/base URL, its own temp sandbox and restores globalThis.fetch. */

import { afterEach, describe, expect, test, } from "bun:test";
import { createHash, } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import { honkboxArtifactKindRule, } from "./artifact-selection";
import {
  cleanupHonkboxArtifact,
  HonkboxArtifactDeliveryUnavailableError,
  HonkboxArtifactValidationError,
} from "./artifacts";
import { HonkboxBlenderUnavailableError, } from "./blender";
import {
  HONKBOX_BLENDER_ARTIFACT_KIND,
  ingestBlenderJobArtifact,
  selectBlenderArtifact,
} from "./blender-ingest";
import { type HonkboxProbeSuccess, parseHonkboxCapabilities, } from "./capabilities";
import { type HonkboxJobEvent, } from "./result-ingest";

const SECRET = "test-key-abc123";
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
},);

const PORT_BASE = 23_000 + (process.pid % 10_000);
let portSeq = 0;
function nextPort(): number {
  portSeq += 1;
  return PORT_BASE + portSeq;
}

interface CapsDoc {
  readonly [key: string]: unknown;
  readonly features: Record<string, unknown>;
  readonly storage: Record<string, unknown>;
}

function liveProbe(mutate?: (doc: CapsDoc,) => void,): HonkboxProbeSuccess {
  const doc: CapsDoc = {
    api_version: "v1",
    features: { jobs: true, blender: true, artifact_delivery: true, },
    storage: { data_dir_present: true, },
    formats: { read: [], write: [], limits: { body_bytes: 1_048_576, }, },
    openapi: "/v1/openapi.json",
    models: "/v1/models",
  };

  mutate?.(doc,);
  const parsed = parseHonkboxCapabilities(doc,);
  if (!parsed.ok) { throw new Error(parsed.error,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 0, };
}

function frame(id: string, kind: string, index: number,): HonkboxJobEvent {
  return { event: "job_result", cancelled: false, artifactId: id, artifactKind: kind, artifactIndex: index, };
}

function resultFrame(id: string, bytes: Buffer<ArrayBuffer>,): HonkboxJobEvent {
  return {
    ...frame(id, HONKBOX_BLENDER_ARTIFACT_KIND, 0,),
    sha256: createHash("sha256",).update(bytes,).digest("hex",),
    sizeBytes: bytes.byteLength,
    artifactPrimary: true,
  };
}

function options(port: number, probe: HonkboxProbeSuccess, frames: readonly HonkboxJobEvent[],) {
  return {
    baseUrl: `http://127.0.0.1:${String(port,)}/v1///`,
    apiKey: SECRET,
    probe,
    jobId: "job_blender_1",
    frames,
  };
}

/** Owned sandbox under the shared honkbox temp bucket. */
function sandbox(): string {
  return mkdtempSync(join(appTmpRoot("honkbox",), "hb-blender-test-",),);
}

/** @param port - fake server port
 * @param id - artifact id the stub serves
 * @param bytes - GLB bytes
 * @param contentType - served MIME type
 */
function stubArtifact(port: number, id: string, bytes: Buffer<ArrayBuffer>, contentType = "model/gltf-binary",): void {
  const expected = `http://127.0.0.1:${String(port,)}/v1/artifacts/${encodeURIComponent(id,)}/bytes`;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit,) => {
    expect(String(url,),).toBe(expected,);
    expect(new Headers(init?.headers,).get("Authorization",),).toBe(`Bearer ${SECRET}`,);
    expect(new Headers(init?.headers,).get("Range",),).toBe("bytes=0-1048575",);
    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": contentType,
        "content-range": `bytes 0-${String(bytes.byteLength - 1,)}/${String(bytes.byteLength,)}`,
      },
    },);
  }) as typeof fetch;
}

test("the Blender deliverable kind is the kind the asset store accepts", () => {
  expect(HONKBOX_BLENDER_ARTIFACT_KIND,).toBe("model",);
  expect(honkboxArtifactKindRule(HONKBOX_BLENDER_ARTIFACT_KIND,),).toEqual({
    assetType: "model",
    mimePrefix: "model/",
  },);
});

describe("Blender artifact selection", () => {
  test("picks the model frame over previews and texture maps", () => {
    const frames = [
      frame("preview", "image", 0,),
      frame("map", "map", 1,),
      frame("glb", "model", 2,),
    ];

    expect(selectBlenderArtifact(frames,)?.artifactId,).toBe("glb",);
  });

  test("an explicit artifact id still has to be a model frame", () => {
    const frames = [frame("glb-a", "model", 0,), frame("glb-b", "model", 1,), frame("png", "image", 2,),];
    expect(selectBlenderArtifact(frames, { artifactId: "glb-b", },)?.artifactId,).toBe("glb-b",);
    expect(selectBlenderArtifact(frames, { artifactId: "png", },),).toBeUndefined();
    expect(selectBlenderArtifact([frame("png", "image", 0,),],),).toBeUndefined();
  });
});

describe("Blender artifact ingest", () => {
  test("stages the GLB through the shared downloader and cleans up", async () => {
    const dir = sandbox();
    try {
      const port = nextPort();
      const bytes = Buffer.from("glb-binary-fixture",);
      const id = "b".repeat(64,);
      const frameRow = resultFrame(id, bytes,);
      stubArtifact(port, id, bytes,);

      const outcome = await ingestBlenderJobArtifact(options(port, liveProbe(), [frameRow,],),);
      expect(outcome.ok,).toBe(true,);
      if (!outcome.ok) { return; }
      expect(outcome.ingest.artifactId,).toBe(id,);
      expect(outcome.ingest.downloaded.sha256,).toBe(frameRow.sha256!,);
      expect(outcome.ingest.downloaded.sizeBytes,).toBe(bytes.byteLength,);
      expect(outcome.ingest.downloaded.path.startsWith(join(appTmpRoot("honkbox",),),),).toBe(true,);
      expect(readFileSync(outcome.ingest.downloaded.path,),).toEqual(bytes,);

      await cleanupHonkboxArtifact(outcome.ingest.downloaded,);
    } finally {
      rmSync(dir, { recursive: true, force: true, },);
    }
  });

  test("fails closed before any I/O without both capabilities", async () => {
    const mutations: ReadonlyArray<(doc: CapsDoc,) => void> = [
      (doc,) => {
        doc.features.blender = false;
      },
      (doc,) => {
        doc.features.artifact_delivery = false;
      },
      (doc,) => {
        doc.storage.data_dir_present = false;
      },
    ];

    for (const mutate of mutations) {
      const port = nextPort();
      let calls = 0;
      globalThis.fetch = (() => {
        calls += 1;
        throw new Error("unexpected fetch",);
      }) as unknown as typeof fetch;

      const bytes = Buffer.from("glb",);
      const failure = await ingestBlenderJobArtifact(
        options(port, liveProbe(mutate,), [resultFrame("c".repeat(64,), bytes,),],),
      ).then(() => undefined, (error: unknown,) => error,);

      expect(failure,).toBeInstanceOf(Error,);
      const expected = mutate === mutations[0]
        ? HonkboxBlenderUnavailableError
        : HonkboxArtifactDeliveryUnavailableError;

      expect(failure,).toBeInstanceOf(expected,);
      expect(calls,).toBe(0,);
    }
  });

  test("returns a structured no-model result without downloading", async () => {
    const port = nextPort();
    let calls = 0;
    globalThis.fetch = (() => {
      calls += 1;
      throw new Error("unexpected fetch",);
    }) as unknown as typeof fetch;

    const outcome = await ingestBlenderJobArtifact(
      options(port, liveProbe(), [frame("preview", "image", 0,),],),
    );

    expect(outcome,).toEqual({
      ok: false,
      reason: "no-model-artifact",
      detail: "no model artifact recovered for Blender job job_blender_1",
    },);

    expect(calls,).toBe(0,);
  });

  test("refuses a digest mismatch and leaves no staged file", async () => {
    const before = readdirSync(appTmpRoot("honkbox",),).filter((entry,) => entry.startsWith("honkbox-artifact-",));
    const port = nextPort();
    const bytes = Buffer.from("wrong-bytes",);
    const id = "d".repeat(64,);
    stubArtifact(port, id, bytes,);
    const frameRow = { ...resultFrame(id, bytes,), sha256: "e".repeat(64,), };

    const failure = await ingestBlenderJobArtifact(
      options(port, liveProbe(), [frameRow,],),
    ).then(() => undefined, (error: unknown,) => error,);

    expect(failure,).toBeInstanceOf(HonkboxArtifactValidationError,);

    const after = readdirSync(appTmpRoot("honkbox",),).filter((entry,) => entry.startsWith("honkbox-artifact-",));
    expect(after.sort(),).toEqual(before.sort(),);
  });
});
