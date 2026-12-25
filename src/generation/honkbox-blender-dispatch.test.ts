// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The Blender route caller must turn one finished Blender job into exactly
 * one model asset row plus the caller's entity link; a cancelled job or a
 * job with no model frame must write nothing. The honkbox side is a fetch
 * stub: submit 202, a two-frame SSE feed, artifact bytes.
 */
import { afterAll, afterEach, describe, expect, test, } from "bun:test";
import { createHash, randomUUID, } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import { getAssetLinks, } from "../assets/service/links";
import type { Config, } from "../config/schema";
import { AssetLinkEntity, } from "../db/enums";
import { type HonkboxProbeSuccess, parseHonkboxCapabilities, } from "../integrations/honkbox/capabilities";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { insertUsers, } from "../test-utils/insert-helpers";
import {
  collectHonkboxBlenderJob,
  dispatchHonkboxBlenderJob,
  type HonkboxBlenderTarget,
  honkboxBlenderTarget,
} from "./honkbox-blender-dispatch";

const GLB = Buffer.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0,],);
const GLB_HEX = createHash("sha256",).update(GLB,).digest("hex",);
const JOB_ID = "job-blender-1";
const ARTIFACT_ID = "b".repeat(64,);
const SECRET = "test-key-abc123";
const BASE = "http://127.0.0.1:9/v1";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
},);

const scratchRoot = join(process.cwd(), ".tmp", "glb-dispatch-tests",);
mkdirSync(scratchRoot, { recursive: true, mode: 0o700, },);
const dirs: string[] = [];
const fixtures: TestDb[] = [];

afterAll(async () => {
  for (const dir of dirs) { rmSync(dir, { recursive: true, force: true, },); }
  for (const fixture of fixtures) { await destroyTestDb(fixture,); }
},);

function makeUploadDir(): string {
  const dir = mkdtempSync(join(scratchRoot, "upload-",),);
  dirs.push(dir,);
  return dir;
}

async function makeDb(): Promise<{ db: TestDb["db"]; ownerId: string }> {
  const db = await createTestDb();
  fixtures.push(db,);
  const ownerId = randomUUID();
  await insertUsers(db.db, `u-${ownerId}`, "U", { id: ownerId, } as never,);
  return { db: db.db, ownerId, };
}

/** Live probe with the Blender job, event feed and artifact-delivery flags on. */
function liveProbe(): HonkboxProbeSuccess {
  const parsed = parseHonkboxCapabilities({
    api_version: "v1",
    server: { name: "honkbox", version: "0.9.0", },
    features: { jobs: true, blender: true, artifact_delivery: true, events: true, },
    mesh: { enabled: true, },
    storage: { data_dir_present: true, },
    external_tools: {
      tools: [{
        id: "blender",
        version: "4.5.15",
        capabilities: ["render",],
        devices: [],
        available: true,
      },],
    },
    formats: { read: [], write: [], limits: { body_bytes: 1_048_576, }, },
    openapi: "/v1/openapi.json",
    models: "/v1/models",
  },);

  if (!parsed.ok) { throw new Error(parsed.error,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 0, };
}

function target(): HonkboxBlenderTarget {
  return { endpoint: { baseUrl: BASE, apiKey: SECRET, }, probe: liveProbe(), };
}

function requestBody(): Record<string, unknown> {
  return {
    manifest: 1,
    input: { asset_id: "a".repeat(64,), format: "glb", sha256: GLB_HEX, },
    stages: [{ op: "export_glb", },],
    engine: { blender_version: "4.2.0", },
    output: { format: "glb", max_bytes: 1_048_576, },
  };
}

/** Route the three honkbox calls to canned answers; the SSE feed is injected. */
function stubHonkbox(sse: string, seen: { submit?: unknown },): void {
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit,) => {
    const href = String(url,);
    const headers = new Headers(init?.headers,);
    if (href === `${BASE}/jobs/blender`) {
      expect(init?.method,).toBe("POST",);
      expect(headers.get("Authorization",),).toBe(`Bearer ${SECRET}`,);
      const body = JSON.parse(String(init?.body,),) as Record<string, unknown>;
      seen.submit = body;
      return Response.json({ job_id: JOB_ID, status: "queued", }, { status: 202, },);
    }

    if (href === `${BASE}/events`) {
      return new Response(sse, { headers: { "content-type": "text/event-stream", }, },);
    }

    expect(href,).toBe(`${BASE}/artifacts/${ARTIFACT_ID}/bytes`,);
    expect(headers.get("Authorization",),).toBe(`Bearer ${SECRET}`,);
    expect(headers.get("Range",),).toBe("bytes=0-1048575",);
    return new Response(GLB, {
      status: 200,
      headers: {
        "content-type": "model/gltf-binary",
        "content-range": `bytes 0-${String(GLB.byteLength - 1,)}/${String(GLB.byteLength,)}`,
      },
    },);
  }) as typeof fetch;
}

function frame(payload: Record<string, unknown>,): string {
  return `event: ${String(payload.event,)}\ndata: ${JSON.stringify(payload,)}\n\n`;
}

function successFeed(): string {
  return frame({
    event: "job_result",
    id: JOB_ID,
    artifact_id: ARTIFACT_ID,
    artifact_kind: "model",
    artifact_index: 0,
    artifact_primary: true,
    sha256: GLB_HEX,
    size_bytes: GLB.byteLength,
  },) + frame({ event: "job_finished", id: JOB_ID, status: "ok", },);
}

describe("dispatchHonkboxBlenderJob", () => {
  test("a GLB artifact produces an assets row plus the caller link", async () => {
    const { db, ownerId, } = await makeDb();
    const uploadDir = makeUploadDir();
    const seen: { submit?: unknown } = {};
    stubHonkbox(successFeed(), seen,);

    const outcome = await dispatchHonkboxBlenderJob({
      ...target(),
      request: requestBody() as never,
      database: db,
      uploadDir,
      ownerId,
      links: [{ entityType: AssetLinkEntity.Character, entityId: "char-1", label: "generated", },],
    },);

    expect(outcome.ok,).toBe(true,);
    if (!outcome.ok) { return; }
    expect(outcome.artifactId,).toBe(ARTIFACT_ID,);
    expect(outcome.asset.asset_type,).toBe("model",);
    expect(outcome.asset.mime_type,).toBe("model/gltf-binary",);
    expect(outcome.sizeBytes,).toBe(GLB.byteLength,);

    // The typed submit crossed the boundary intact.
    const submit = seen.submit as Record<string, unknown>;
    expect(submit.manifest,).toBe(1,);
    expect((submit.output as Record<string, unknown>).format,).toBe("glb",);

    const rows = await db.selectFrom("assets",).selectAll().where("id", "=", outcome.asset.id,).execute();
    expect(rows,).toHaveLength(1,);
    expect(rows[0]!.owner_id,).toBe(ownerId,);
    expect(readFileSync(join(uploadDir, rows[0]!.storage_path,),),).toEqual(GLB,);

    const links = await getAssetLinks(db, outcome.asset.id,);
    expect(links,).toHaveLength(1,);
    expect(links[0]!.entity_type,).toBe("character",);
    expect(links[0]!.entity_id,).toBe("char-1",);
    expect(links[0]!.label,).toBe("generated",);
  });

  test("a cancelled job writes neither an asset nor a link", async () => {
    const { db, ownerId, } = await makeDb();
    stubHonkbox(frame({ event: "job_cancelled", id: JOB_ID, },), {},);
    const before = await db.selectFrom("assets",).select("id",).execute();

    const outcome = await dispatchHonkboxBlenderJob({
      ...target(),
      request: requestBody() as never,
      database: db,
      uploadDir: makeUploadDir(),
      ownerId,
      links: [{ entityType: AssetLinkEntity.Character, entityId: "char-1", },],
    },);

    expect(outcome,).toEqual({ ok: false, reason: "cancelled", detail: `job ${JOB_ID} was cancelled`, },);
    const after = await db.selectFrom("assets",).select("id",).execute();
    expect(after.length,).toBe(before.length,);
  });

  test("a failed job writes neither an asset nor a link", async () => {
    const { db, ownerId, } = await makeDb();
    stubHonkbox(frame({ event: "job_finished", id: JOB_ID, status: "failed", },), {},);
    const before = await db.selectFrom("assets",).select("id",).execute();

    const outcome = await dispatchHonkboxBlenderJob({
      ...target(),
      request: requestBody() as never,
      database: db,
      uploadDir: makeUploadDir(),
      ownerId,
      links: [{ entityType: AssetLinkEntity.Character, entityId: "char-1", },],
    },);

    expect(outcome,).toEqual({ ok: false, reason: "failed", detail: `job ${JOB_ID} failed`, },);
    const after = await db.selectFrom("assets",).select("id",).execute();
    expect(after.length,).toBe(before.length,);
  });

  test("a stalled event stream rejects within the collection deadline", async () => {
    const { db, ownerId, } = await makeDb();
    const cancelled: Array<boolean> = [];
    globalThis.fetch = (async (url: string | URL | Request,) => {
      const href = String(url,);
      if (href === `${BASE}/jobs/blender`) {
        return Response.json({ job_id: JOB_ID, status: "queued", }, { status: 202, },);
      }

      if (href === `${BASE}/events`) {
        // Never yields and never closes: a hung honkbox worker.
        const body = new ReadableStream<Uint8Array>({
          start(controller,) {
            controller.enqueue(new TextEncoder().encode("event: keepalive\n\n",),);
          },
          cancel() {
            cancelled.push(true,);
          },
        },);

        return new Response(body, { headers: { "content-type": "text/event-stream", }, },);
      }

      throw new Error(`unexpected fetch ${href}`,);
    }) as typeof fetch;

    const outcome = await dispatchHonkboxBlenderJob({
      ...target(),
      request: requestBody() as never,
      database: db,
      uploadDir: makeUploadDir(),
      ownerId,
      links: [],
      collectDeadlineMs: 50,
    },);

    expect(outcome,).toEqual({
      ok: false,
      reason: "failed",
      detail: expect.stringContaining("deadline",),
    },);

    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(0,);
  }, { timeout: 5_000, },);

  test("a job with no model frame writes nothing", async () => {
    const { db, ownerId, } = await makeDb();
    stubHonkbox(frame({ event: "job_finished", id: JOB_ID, status: "ok", },), {},);

    const outcome = await dispatchHonkboxBlenderJob({
      ...target(),
      request: requestBody() as never,
      database: db,
      uploadDir: makeUploadDir(),
      ownerId,
      links: [],
    },);

    expect(outcome,).toEqual({
      ok: false,
      reason: "no-model-artifact",
      detail: expect.stringContaining(JOB_ID,),
    },);

    expect(await db.selectFrom("assets",).select("id",).execute(),).toHaveLength(0,);
  });
});

describe("collectHonkboxBlenderJob", () => {
  test("collects an already-submitted job and stores its GLB", async () => {
    const { db, ownerId, } = await makeDb();
    const uploadDir = makeUploadDir();
    stubHonkbox(successFeed(), {},);

    const outcome = await collectHonkboxBlenderJob({
      ...target(),
      jobId: JOB_ID,
      database: db,
      uploadDir,
      ownerId,
      links: [],
    },);

    expect(outcome.ok,).toBe(true,);
    if (!outcome.ok) { return; }
    expect(outcome.artifactId,).toBe(ARTIFACT_ID,);
    expect(outcome.asset.asset_type,).toBe("model",);
    expect(readFileSync(join(uploadDir, outcome.asset.storage_path,),),).toEqual(GLB,);
  });
});

describe("honkboxBlenderTarget", () => {
  test("is undefined when honkbox is not configured", async () => {
    const { db, } = await makeDb();
    const resolved = await honkboxBlenderTarget({
      config: { generation: {}, } as unknown as Config,
      database: db,
    },);

    expect(resolved,).toBeUndefined();
  });
});
