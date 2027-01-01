// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for openscad-gen-route.ts - typed OpenSCAD submit validated against
 * the live probe, manifest-verified STL ingest, and the status mapping.
 */
import { afterEach, beforeEach, expect, it, mock, } from "bun:test";
import { createHash, } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import { getAssetLinks, } from "../assets/service/links";
import * as realConfigLoad from "../config/load";
import { MessageRole, } from "../db/enums";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { insertActors, insertChats, insertMessages, } from "../test-utils/insert-helpers";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";
import { setGenerationHeld, } from "./global-hold";
import type * as openscadGenRoute from "./openscad-gen-route";

const SECRET = "test-key-abc123";
const BUNDLE_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const REGISTRY_JOB_ID = `job_${BUNDLE_ID}`;
const ARTIFACT_ID = "openscad-stl-artifact";
const STL = Buffer.from("solid fixture\nendsolid fixture\n",);
const originalFetch = globalThis.fetch;
const scratchRoot = join(process.cwd(), ".tmp", "openscad-route-tests",);
mkdirSync(scratchRoot, { recursive: true, mode: 0o700, },);

let configBaseUrl: string | null = null;
let uploadDir = "";
let handleOpenScadGeneration: typeof openscadGenRoute.handleOpenScadGeneration;

if (ISOLATED) {
  mock.module("../config/load", () => ({
    ...realConfigLoad,
    loadConfig: () => ({
      assets: { uploadDir, },
      generation: {
        providers: {
          openaiCompatible: configBaseUrl
            ? [{ name: "honkbox", baseUrl: configBaseUrl, apiKey: SECRET, },]
            : [],
        },
      },
    }),
  }),);

  ({ handleOpenScadGeneration, } = await import("./openscad-gen-route"));
}

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body?: unknown;
}

let baseCounter = 0;
let baseUrl = "";
let fixture: TestDb;
let fetchCalls: FetchCall[] = [];
let submittedBody: Record<string, unknown> | null = null;
let submitOverride: (() => Response | Promise<Response>) | null = null;
let eventsSse: string | null = null;
let capabilitiesOverride: Record<string, unknown> | null = null;
let manifestOverride: unknown | null = null;
let artifactBytes = STL;

function artifactSha(bytes = artifactBytes,): string {
  return createHash("sha256",).update(bytes,).digest("hex",);
}

/** Capabilities doc with every OpenSCAD prerequisite enabled. */
function capabilitiesDoc(): Record<string, unknown> {
  return {
    api_version: "v1",
    server: { name: "honkbox", version: "0.9.0", },
    features: {
      vision: { built: false, models: 0, },
      controlnet: { available: false, models: 0, },
      jobs: true,
      events: true,
      openscad: true,
      artifact_delivery: true,
    },
    formats: { read: [], write: [], limits: {}, },
    auth: { mode: "bearer", },
    queue: { gpu_slots: 0, queue_wait_secs: 0, retry_after_secs: 0, kinds: [], },
    storage: { data_dir_present: true, },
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

/** @param value - JSON response body
 * @param status - HTTP status
 * @returns a JSON Response
 */
function json(value: unknown, status = 200,): Response {
  return new Response(JSON.stringify(value,), {
    status,
    headers: { "content-type": "application/json", },
  },);
}

/** @param expires - signed URL expiry
 * @returns the provider's relative signed manifest URL
 */
function manifestUrl(expires: number,): string {
  return `/v1/jobs/${BUNDLE_ID}/content/manifest.json?expires=${String(expires,)}&sig=${"a".repeat(64,)}&scope=read`;
}

/** @param request - the typed request that was submitted
 * @returns a producer-shaped completion fixture echoing it
 */
function completionFor(request: Record<string, unknown>,): Record<string, unknown> {
  const engine = request.engine as { openscad_version: string };
  const prop = request.prop as Record<string, unknown>;
  const bytes = artifactBytes.length;
  return {
    manifest: 1,
    openscad_version: engine.openscad_version,
    recipe_version: "openscad-prop-v1",
    recipe_sha256: "b".repeat(64,),
    job: { prop, },
    artifacts: [{
      name: "output.stl",
      kind: "stl",
      bytes,
      sha256: artifactSha(),
      artifact_id: ARTIFACT_ID,
    },],
    warnings: [],
    stats: { triangles: 12, min_mm: [0, 0, 0,], max_mm: [20, 10, 5,], },
  };
}

/** @param payload - SSE data payload
 * @returns one SSE frame
 */
function frame(payload: Record<string, unknown>,): string {
  return `event: ${String(payload.event,)}\ndata: ${JSON.stringify(payload,)}\n\n`;
}

/** SSE feed with one successful STL result. */
function successSse(): string {
  return frame({
    event: "job_result",
    id: REGISTRY_JOB_ID,
    artifact_id: ARTIFACT_ID,
    sha256: artifactSha(),
    size_bytes: artifactBytes.length,
  },) + frame({ event: "job_finished", id: REGISTRY_JOB_ID, status: "ok", },);
}

function installFetch(): void {
  const base = baseUrl;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit,) => {
    const href = String(url,);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers,);
    let parsedBody: unknown;
    if (typeof init?.body === "string") { parsedBody = JSON.parse(init.body,); }
    fetchCalls.push({ url: href, method, headers, body: parsedBody, },);

    if (href === `${base}/capabilities`) {
      return json(capabilitiesOverride ?? capabilitiesDoc(),);
    }

    if (href === `${base}/jobs/openscad`) {
      submittedBody = parsedBody as Record<string, unknown>;
      if (submitOverride) { return await submitOverride(); }
      return json({ job_id: REGISTRY_JOB_ID, status: "queued", bundle: BUNDLE_ID, }, 202,);
    }

    if (href === `${base}/events`) {
      return new Response(eventsSse ?? successSse(), {
        headers: { "content-type": "text/event-stream", },
      },);
    }

    if (href === `${base}/artifacts/${ARTIFACT_ID}/bytes`) {
      return new Response(artifactBytes, {
        status: 200,
        headers: {
          "content-type": "model/stl",
          "content-range": `bytes 0-${String(artifactBytes.length - 1,)}/${String(artifactBytes.length,)}`,
        },
      },);
    }

    if (href === `${base}/content-urls`) {
      const expires = Math.floor(Date.now() / 1000,) + 60;
      return json({ url: manifestUrl(expires,), expires_unix: expires, },);
    }

    if (href.includes("/content/manifest.json",)) {
      return json(manifestOverride ?? completionFor(submittedBody ?? {},),);
    }

    throw new Error(`unexpected fetch ${href}`,);
  }) as typeof fetch;
}

function submitCalls(): FetchCall[] {
  return fetchCalls.filter((call,) => call.url === `${baseUrl}/jobs/openscad`);
}

async function seedDb(): Promise<void> {
  for (const id of ["owner-user", "other-user",]) {
    await fixture.db.insertInto("users",).values({
      id,
      username: id,
      display_name: id,
      role: "solo",
      status: "active",
      settings: "{}",
    },).execute();
  }

  await insertChats(fixture.db, "Own chat", "owner-user", { id: "own-chat", } as never,);
  await insertActors(fixture.db, "Owner", {
    id: "owner-actor",
    user_id: "owner-user",
    owner_id: "owner-user",
  } as never,);

  await insertMessages(fixture.db, "own-chat", "owner-actor", MessageRole.Assistant, "hello", {
    id: "own-msg",
  },);

  await insertChats(fixture.db, "Other chat", "other-user", { id: "other-chat", } as never,);
  await insertActors(fixture.db, "Other", {
    id: "other-actor",
    user_id: "other-user",
    owner_id: "other-user",
  } as never,);

  await insertMessages(fixture.db, "other-chat", "other-actor", MessageRole.Assistant, "private", {
    id: "other-msg",
  },);
}

beforeEach(async () => {
  baseCounter += 1;
  baseUrl = `http://127.0.0.1:${String(20_000 + baseCounter,)}/v1`;
  configBaseUrl = baseUrl;
  uploadDir = mkdtempSync(join(scratchRoot, "upload-",),);
  fetchCalls = [];
  submittedBody = null;
  submitOverride = null;
  eventsSse = null;
  capabilitiesOverride = null;
  manifestOverride = null;
  artifactBytes = STL;
  installFetch();
  fixture = await createTestDb();
  await seedDb();
},);

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await destroyTestDb(fixture,);
  rmSync(uploadDir, { recursive: true, force: true, },);
},);

function boxBody(overrides?: Record<string, unknown>,): Record<string, unknown> {
  return {
    manifest: 1,
    prop: { kind: "box", width_mm: 20, depth_mm: 10, height_mm: 5, },
    engine: { openscad_version: "2021.01", },
    output: { max_bytes: 1024, },
    ...overrides,
  };
}

function cylinderBody(overrides?: Record<string, unknown>,): Record<string, unknown> {
  return {
    manifest: 1,
    prop: { kind: "cylinder", diameter_mm: 12, height_mm: 40, segments: 32, },
    engine: { openscad_version: "2021.01", },
    output: { max_bytes: 1024, },
    timeout_secs: 60,
    ...overrides,
  };
}

async function assetRows() {
  return await fixture.db.selectFrom("assets",).selectAll().where("owner_id", "=", "owner-user",)
    .execute();
}

describeOrSkip("handleOpenScadGeneration - persisted model asset", () => {
  it("persists a linked model/stl asset for a valid box", async () => {
    const res = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(200,);

    const payload = await res.json() as {
      data: { id: string; url: string; filename: string; mimeType: string; artifactId: string; sizeBytes: number };
    };

    expect(payload.data.mimeType,).toBe("model/stl",);
    expect(payload.data.filename,).toBe(`${artifactSha()}.stl`,);
    expect(payload.data.artifactId,).toBe(ARTIFACT_ID,);
    expect(payload.data.sizeBytes,).toBe(STL.length,);
    expect(payload.data.url,).toBe(`/api/v1/assets/${payload.data.id}/raw`,);

    const rows = await assetRows();
    expect(rows,).toHaveLength(1,);
    expect(rows[0]!.mime_type,).toBe("model/stl",);
    expect(rows[0]!.asset_type,).toBe("model",);

    expect(submitCalls(),).toHaveLength(1,);
    expect(submitCalls()[0]!.body,).toEqual({
      manifest: 1,
      prop: { kind: "box", width_mm: 20, depth_mm: 10, height_mm: 5, },
      engine: { openscad_version: "2021.01", },
      output: { max_bytes: 1024, },
    },);
  });

  it("persists a linked model/stl asset for a valid cylinder", async () => {
    const res = await handleOpenScadGeneration(cylinderBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(200,);
    const rows = await assetRows();
    expect(rows,).toHaveLength(1,);
    expect(rows[0]!.mime_type,).toBe("model/stl",);
    expect(submitCalls()[0]!.body,).toEqual({
      manifest: 1,
      prop: { kind: "cylinder", diameter_mm: 12, height_mm: 40, segments: 32, },
      engine: { openscad_version: "2021.01", },
      output: { max_bytes: 1024, },
      timeout_secs: 60,
    },);
  });

  it("forwards a valid idempotencyKey as the Idempotency-Key header", async () => {
    const res = await handleOpenScadGeneration(
      boxBody({ idempotencyKey: "key-1", },),
      fixture.db,
      "owner-user",
    );

    expect(res.status,).toBe(200,);
    expect(submitCalls()[0]!.headers.get("idempotency-key",),).toBe("key-1",);
  });

  it("forwards an owned messageId and links the resolved chat", async () => {
    const res = await handleOpenScadGeneration(
      boxBody({ messageId: "own-msg", },),
      fixture.db,
      "owner-user",
    );

    expect(res.status,).toBe(200,);
    const payload = await res.json() as { data: { id: string } };
    const links = await getAssetLinks(fixture.db, payload.data.id,);
    expect(links,).toContainEqual(expect.objectContaining({
      entity_type: "message",
      entity_id: "own-msg",
      label: "generated",
    },),);

    expect(links,).toContainEqual(expect.objectContaining({
      entity_type: "chat",
      entity_id: "own-chat",
      label: "generated",
    },),);
  });

  it("links an owned chatId", async () => {
    const res = await handleOpenScadGeneration(
      boxBody({ chatId: "own-chat", },),
      fixture.db,
      "owner-user",
    );

    expect(res.status,).toBe(200,);
    const payload = await res.json() as { data: { id: string } };
    const links = await getAssetLinks(fixture.db, payload.data.id,);
    expect(links,).toContainEqual(expect.objectContaining({
      entity_type: "chat",
      entity_id: "own-chat",
      label: "generated",
    },),);
  });
},);

describeOrSkip("handleOpenScadGeneration - request validation", () => {
  it("returns 400 for an unknown field before submit", async () => {
    const res = await handleOpenScadGeneration(
      boxBody({ scad: "cube([1,1,1]);", },),
      fixture.db,
      "owner-user",
    );

    expect(res.status,).toBe(400,);
    expect(submitCalls(),).toHaveLength(0,);
  });

  it("returns 400 for out-of-range dimensions before submit", async () => {
    const res = await handleOpenScadGeneration(
      boxBody({ prop: { kind: "box", width_mm: 999, depth_mm: 10, height_mm: 5, }, },),
      fixture.db,
      "owner-user",
    );

    expect(res.status,).toBe(400,);
    expect(submitCalls(),).toHaveLength(0,);
  });

  it("returns 400 for an invalid prop kind before submit", async () => {
    const res = await handleOpenScadGeneration(
      boxBody({ prop: { kind: "cone", diameter_mm: 10, height_mm: 5, }, },),
      fixture.db,
      "owner-user",
    );

    expect(res.status,).toBe(400,);
    expect(submitCalls(),).toHaveLength(0,);
  });

  it("returns 400 for an engine version mismatch before submit", async () => {
    const res = await handleOpenScadGeneration(
      boxBody({ engine: { openscad_version: "2099.01", }, },),
      fixture.db,
      "owner-user",
    );

    expect(res.status,).toBe(400,);
    expect(submitCalls(),).toHaveLength(0,);
  });

  it("returns 400 for a malformed idempotencyKey before submit", async () => {
    for (const bad of ["", "x".repeat(129,), 42,]) {
      const res = await handleOpenScadGeneration(
        boxBody({ idempotencyKey: bad, },),
        fixture.db,
        "owner-user",
      );

      expect(res.status,).toBe(400,);
    }

    expect(submitCalls(),).toHaveLength(0,);
  });

  it("returns 400 for a non-object body", async () => {
    for (const bad of [null, [], "scad",]) {
      const res = await handleOpenScadGeneration(bad, fixture.db, "owner-user",);
      expect(res.status,).toBe(400,);
    }

    expect(submitCalls(),).toHaveLength(0,);
  });
},);

describeOrSkip("handleOpenScadGeneration - capability and auth refusals", () => {
  it("returns 501 when the openscad capability is off", async () => {
    const doc = capabilitiesDoc();
    (doc.features as Record<string, unknown>).openscad = false;
    capabilitiesOverride = doc;
    const res = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(501,);
    expect(submitCalls(),).toHaveLength(0,);
  });

  it("returns 501 when the external openscad tool is unavailable", async () => {
    const doc = capabilitiesDoc();
    (doc.external_tools as { tools: Record<string, unknown>[] }).tools[0]!.available = false;
    capabilitiesOverride = doc;
    const res = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(501,);
    expect(submitCalls(),).toHaveLength(0,);
  });

  it("returns 501 when OpenSCAD limits are not advertised", async () => {
    const doc = capabilitiesDoc();
    delete doc.openscad_limits;
    capabilitiesOverride = doc;
    const res = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(501,);
    expect(submitCalls(),).toHaveLength(0,);
  });

  it("returns 501 when no honkbox endpoint is configured", async () => {
    configBaseUrl = null;
    const res = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(501,);
    expect(fetchCalls,).toHaveLength(0,);
  });

  it("returns 401 without a caller before any I/O", async () => {
    const res = await handleOpenScadGeneration(boxBody(), fixture.db,);
    expect(res.status,).toBe(401,);
    expect(fetchCalls,).toHaveLength(0,);
  });

  it("returns 409 when generation is held", async () => {
    await setGenerationHeld(fixture.db, true,);
    const res = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(409,);
    expect(submitCalls(),).toHaveLength(0,);
  });

  it("checks chat authorization before the global hold", async () => {
    await setGenerationHeld(fixture.db, true,);
    try {
      const foreign = await handleOpenScadGeneration(
        boxBody({ chatId: "own-chat", },),
        fixture.db,
        "other-user",
      );

      expect(foreign.status,).toBe(403,);
      expect(fetchCalls,).toHaveLength(0,);

      const owned = await handleOpenScadGeneration(
        boxBody({ chatId: "own-chat", },),
        fixture.db,
        "owner-user",
      );

      expect(owned.status,).toBe(409,);
      expect((await owned.json() as { error: string }).error,).toBe(
        "Generation is paused by the operator - try again later",
      );

      expect(submitCalls(),).toHaveLength(0,);

      const unlinked = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
      expect(unlinked.status,).toBe(409,);
      expect(submitCalls(),).toHaveLength(0,);
    } finally {
      await setGenerationHeld(fixture.db, false,);
    }
  });

  it("refuses a foreign chatId without dispatch", async () => {
    const res = await handleOpenScadGeneration(
      boxBody({ chatId: "other-chat", },),
      fixture.db,
      "owner-user",
    );

    expect(res.status,).toBe(403,);
    expect(submitCalls(),).toHaveLength(0,);
  });

  it("refuses a paused chat after auth without touching upstream", async () => {
    await fixture.db.updateTable("chats",).set({ story_state: JSON.stringify({ isPaused: true, },), },)
      .where("id", "=", "own-chat",).execute();

    const paused = await handleOpenScadGeneration(
      boxBody({ chatId: "own-chat", },),
      fixture.db,
      "owner-user",
    );

    expect(paused.status,).toBe(409,);
    expect((await paused.json() as { error: string }).error,).toBe("Chat is paused - resume to generate",);
    expect(submitCalls(),).toHaveLength(0,);
    expect(fetchCalls,).toHaveLength(0,);

    const foreign = await handleOpenScadGeneration(
      boxBody({ chatId: "own-chat", },),
      fixture.db,
      "other-user",
    );

    expect(foreign.status,).toBe(403,);
    expect(fetchCalls,).toHaveLength(0,);

    await fixture.db.updateTable("chats",).set({ story_state: "{}", },).where("id", "=", "own-chat",)
      .execute();

    const unpaused = await handleOpenScadGeneration(
      boxBody({ chatId: "own-chat", },),
      fixture.db,
      "owner-user",
    );

    expect(unpaused.status,).toBe(200,);
    expect(submitCalls(),).toHaveLength(1,);
  });

  it("refuses a foreign messageId without dispatch", async () => {
    const res = await handleOpenScadGeneration(
      boxBody({ messageId: "other-msg", },),
      fixture.db,
      "owner-user",
    );

    expect(res.status,).toBe(403,);
    expect(submitCalls(),).toHaveLength(0,);
  });

  it("returns 404 for an unknown messageId without dispatch", async () => {
    const res = await handleOpenScadGeneration(
      boxBody({ messageId: "no-such-msg", },),
      fixture.db,
      "owner-user",
    );

    expect(res.status,).toBe(404,);
    expect(submitCalls(),).toHaveLength(0,);
  });

  it("returns 400 when chatId and messageId disagree without dispatch", async () => {
    const res = await handleOpenScadGeneration(
      boxBody({ messageId: "other-msg", chatId: "own-chat", },),
      fixture.db,
      "owner-user",
    );

    expect(res.status,).toBe(400,);
    expect(submitCalls(),).toHaveLength(0,);
  });
},);

describeOrSkip("handleOpenScadGeneration - upstream failure mapping", () => {
  it.each([
    [401, { error: { message: "invalid_api_key", }, },],
    [403, { error: { message: "missing scope", }, },],
    [409, { error: { message: "idempotency conflict", }, },],
  ],)("maps upstream HTTP %i to %i", async (status: number, body: unknown,) => {
    submitOverride = () => json(body, status,);
    const res = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(status,);
    const payload = await res.json() as { error: string };
    expect(payload.error,).not.toContain(SECRET,);
  },);

  it("maps an upstream 502 response to 502", async () => {
    submitOverride = () => json({ error: { message: "upstream failed", }, }, 502,);
    const res = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(502,);
  });

  it("maps a transport failure to 502 without leaking the api key", async () => {
    submitOverride = () => {
      throw new Error("socket hang up",);
    };

    const res = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(502,);
    const payload = await res.json() as { error: string };
    expect(payload.error,).not.toContain(SECRET,);
  });

  it("maps a manifest mismatch to 502", async () => {
    manifestOverride = { ...completionFor(boxBody(),), recipe_version: "openscad-prop-v2", };
    const res = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(502,);
  });

  it("writes no asset when the job is cancelled", async () => {
    eventsSse = frame({ event: "job_cancelled", id: REGISTRY_JOB_ID, },);
    const res = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(409,);
    expect(await assetRows(),).toHaveLength(0,);
  });

  it("writes no asset when the job fails", async () => {
    eventsSse = frame({ event: "job_finished", id: REGISTRY_JOB_ID, status: "failed", },);
    const res = await handleOpenScadGeneration(boxBody(), fixture.db, "owner-user",);
    expect(res.status,).toBe(502,);
    expect(await assetRows(),).toHaveLength(0,);
  });
},);
