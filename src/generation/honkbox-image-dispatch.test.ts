// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Focused tests for the one honkbox production image-job dispatch caller. */

import { afterAll, beforeAll, beforeEach, expect, mock, test, } from "bun:test";
import { createHash, } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, } from "node:fs";
import { join, resolve, } from "node:path";
import {
  HonkboxArtifactDeliveryUnavailableError,
  HonkboxArtifactValidationError,
} from "../integrations/honkbox/artifacts";
import {
  HonkboxAdmissionError,
  type HonkboxProbeResult,
  parseHonkboxCapabilities,
} from "../integrations/honkbox/capabilities";
import * as realProvider from "../integrations/honkbox/provider";
import * as realIngest from "../integrations/honkbox/result-ingest";
import {
  createTestDb,
  destroyTestDb,
  type TestDb,
} from "../test-utils/create-test-db";
import { insertUsers, } from "../test-utils/insert-helpers";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";
import type * as dispatchModule from "./honkbox-image-dispatch";

// Capture before mock.module rewires the live import binding.
const realIngestFn = realIngest.ingestHonkboxJobResult;
const realRunFn = realProvider.runHonkboxImageJob;

const BASE = "http://127.0.0.1:9010/v1";
const BYTES = Buffer.from("honkbox-dispatch-fixture-bytes",);
const HASH = createHash("sha256",).update(BYTES,).digest("hex",);
const SANDBOX_ROOT = resolve(import.meta.dir, "../../.tmp",);
mkdirSync(SANDBOX_ROOT, { recursive: true, },);

const parsed = parseHonkboxCapabilities({
  api_version: "v1",
  server: { name: "honkbox", version: "0.9.0", },
  features: { jobs: true, events: true, artifact_delivery: true, },
  storage: { data_dir_present: true, },
  openapi: "/v1/openapi.json",
  models: "/v1/models",
},);

if (!parsed.ok) { throw new Error("probe fixture did not parse",); }
const PROBE: HonkboxProbeResult = {
  ok: true,
  capabilities: parsed.capabilities,
  supported: true,
  latencyMs: 1,
};

/** Probe carrying a live GPU ledger, shared by the admission cases. */
function gpuLedgerProbe(): HonkboxProbeResult {
  const parsed = parseHonkboxCapabilities({
    api_version: "v1",
    features: { jobs: true, events: true, artifact_delivery: true, },
    storage: { data_dir_present: true, },
    queue: { gpu_slots: 1, },
  },);

  if (!parsed.ok) { throw new Error("gpu ledger fixture rejected",); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 1, };
}

const originalFetch = globalThis.fetch;
let fixture: TestDb;
let uploadDir: string;
let dispatch: typeof dispatchModule;

let runOutcome: realProvider.HonkboxArtifactDeliveryOutcome;
/** Per-test delegate to the real provider, used for the admission guard. */
let runImpl:
  | ((
    opts: realProvider.HonkboxDispatchOptions,
    imageOpts: Parameters<typeof realProvider.runHonkboxImageJob>[1],
    delivery: { artifactDelivery: true },
  ) => Promise<unknown>)
  | null;

let events: Response;
let ingestImpl: typeof realIngest.ingestHonkboxJobResult;
let runCalls: unknown[];
let ingestCalls: unknown[];

if (ISOLATED) {
  mock.module("../integrations/honkbox/provider", () => ({
    ...realProvider,
    runHonkboxImageJob: async (...args: unknown[]) => {
      runCalls.push(args,);
      if (runImpl) {
        return await runImpl(
          args[0] as realProvider.HonkboxDispatchOptions,
          args[1] as Parameters<typeof realProvider.runHonkboxImageJob>[1],
          { artifactDelivery: true, },
        );
      }

      return runOutcome;
    },
    openHonkboxEventStream: async () => events,
  }),);

  mock.module("../integrations/honkbox/result-ingest", () => ({
    ...realIngest,
    ingestHonkboxJobResult: async (opts: Parameters<typeof realIngest.ingestHonkboxJobResult>[0],) => {
      ingestCalls.push(opts,);
      return await ingestImpl(opts,);
    },
  }),);

  dispatch = await import("./honkbox-image-dispatch");
}

beforeAll(async () => {
  fixture = await createTestDb();
},);

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await destroyTestDb(fixture,);
},);

beforeEach(() => {
  uploadDir = mkdtempSync(join(SANDBOX_ROOT, "hb-dispatch-",),);
  runCalls = [];
  ingestCalls = [];
  runImpl = null;
  runOutcome = {
    ok: true,
    job_id: "job-1",
    artifacts: [{ artifact_id: "art-1", content_type: "image/png", size_bytes: BYTES.byteLength, },],
  };

  events = new Response(
    `event: job_result\ndata: ${
      JSON.stringify({
        id: "job-1",
        artifact_id: "art-1",
        sha256: HASH,
        size_bytes: BYTES.byteLength,
      },)
    }\n\n`,
  );

  ingestImpl = realIngestFn;
},);

afterAll(() => {
  if (uploadDir) { rmSync(uploadDir, { recursive: true, force: true, },); }
},);

/** @param username - unique fixture login
 * @returns the owning user id
 */
async function owner(username: string,): Promise<string> {
  await insertUsers(fixture.db, username, username,);
  return (await fixture.db.selectFrom("users",).select("id",).where("username", "=", username,)
    .executeTakeFirstOrThrow()).id;
}

/** Swap globalThis.fetch for the artifact-byte request only. */
async function withBytes(f: () => Promise<void>,): Promise<void> {
  globalThis.fetch = (async () =>
    new Response(BYTES, {
      headers: {
        "content-type": "image/png",
        "content-range": `bytes 0-${BYTES.byteLength - 1}/${BYTES.byteLength}`,
      },
    },)) as unknown as typeof fetch;

  try {
    await f();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

describeOrSkip("dispatchHonkboxImageJob", () => {
  test("one submitted job lands exactly one verified, hashed asset row", async () => {
    const ownerId = await owner("hb-dispatch-success",);
    await withBytes(async () => {
      const outcome = await dispatch.dispatchHonkboxImageJob({
        endpoint: { baseUrl: BASE, apiKey: "secret", },
        probe: PROBE,
        prompt: "a portrait",
        outputFormat: "png",
        database: fixture.db,
        uploadDir,
        ownerId,
        links: [],
      },);

      expect(outcome.ok,).toBe(true,);
      if (!outcome.ok) { return; }
      expect(runCalls.length,).toBe(1,);
      expect(ingestCalls.length,).toBe(1,);
      // dedupe:false keeps content_hash NULL by design; the verified digest
      // travels on the ingest outcome instead of being stored twice.
      expect(outcome.sha256,).toBe(HASH,);
      const row = await fixture.db.selectFrom("assets",).select(["mime_type",],).where("id", "=", outcome.asset.id,)
        .executeTakeFirst();

      expect(row?.mime_type,).toBe("image/png",);
    },);
  });

  test("a cancelled job creates no asset row", async () => {
    const ownerId = await owner("hb-dispatch-cancel",);
    ingestImpl = async () => ({ ok: false, reason: "cancelled", detail: "job job-1 was cancelled", });
    const before = await fixture.db.selectFrom("assets",).select("id",).where("owner_id", "=", ownerId,).execute();

    const outcome = await dispatch.dispatchHonkboxImageJob({
      endpoint: { baseUrl: BASE, },
      probe: PROBE,
      prompt: "a portrait",
      outputFormat: "png",
      database: fixture.db,
      uploadDir,
      ownerId,
      links: [],
    },);

    expect(outcome,).toEqual({ ok: false, reason: "cancelled", detail: "job job-1 was cancelled", },);
    const after = await fixture.db.selectFrom("assets",).select("id",).where("owner_id", "=", ownerId,).execute();
    expect(after.length,).toBe(before.length,);
  });

  test("an artifact mismatch throws the named validation error and persists nothing", async () => {
    const ownerId = await owner("hb-dispatch-mismatch",);
    ingestImpl = async () => {
      throw new HonkboxArtifactValidationError("artifact sha256 does not match job_result",);
    };

    const before = await fixture.db.selectFrom("assets",).select("id",).where("owner_id", "=", ownerId,).execute();

    const run = dispatch.dispatchHonkboxImageJob({
      endpoint: { baseUrl: BASE, },
      probe: PROBE,
      prompt: "a portrait",
      outputFormat: "png",
      database: fixture.db,
      uploadDir,
      ownerId,
      links: [],
    },);

    expect(run,).rejects.toBeInstanceOf(HonkboxArtifactValidationError,);
    await run.catch(() => undefined);
    const after = await fixture.db.selectFrom("assets",).select("id",).where("owner_id", "=", ownerId,).execute();
    expect(after.length,).toBe(before.length,);
  });

  test("a dropped SSE frame is recovered from the jobs snapshot", async () => {
    const ownerId = await owner("hb-dispatch-snapshot",);
    events = new Response("event: events_dropped\ndata: {}\n\n",);
    await withBytes(async () => {
      const outcome = await dispatch.dispatchHonkboxImageJob({
        endpoint: { baseUrl: BASE, },
        probe: PROBE,
        prompt: "a portrait",
        outputFormat: "png",
        database: fixture.db,
        uploadDir,
        ownerId,
        links: [],
        listJobs: async () => ({
          object: "list",
          data: [{
            id: "job-1",
            artifact_id: "snap-art",
            sha256: HASH,
            size_bytes: BYTES.byteLength,
          },],
        }),
      },);

      expect(outcome.ok,).toBe(true,);
      if (!outcome.ok) { return; }
      expect(outcome.artifactId,).toBe("snap-art",);
    },);
  });

  test("a response with no job id throws the named delivery error", async () => {
    const ownerId = await owner("hb-dispatch-no-job-id",);
    runOutcome = { ok: true, artifacts: [], };

    const run = dispatch.dispatchHonkboxImageJob({
      endpoint: { baseUrl: BASE, },
      probe: PROBE,
      prompt: "a portrait",
      outputFormat: "png",
      database: fixture.db,
      uploadDir,
      ownerId,
      links: [],
    },);

    expect(run,).rejects.toBeInstanceOf(HonkboxArtifactDeliveryUnavailableError,);
    await run.catch(() => undefined);
    expect(ingestCalls.length,).toBe(0,);
  });

  test("a live GPU ledger denies a dispatch that already holds a local slot", async () => {
    const ownerId = await owner("hb-dispatch-double-admit",);
    const gpuProbe = gpuLedgerProbe();

    runImpl = async (opts: realProvider.HonkboxDispatchOptions,) =>
      await realRunFn(
        opts,
        { prompt: "a portrait", n: 1, outputFormat: "png", },
        { artifactDelivery: true, },
      );

    const run = dispatch.dispatchHonkboxImageJob({
      endpoint: { baseUrl: BASE, },
      probe: gpuProbe,
      prompt: "a portrait",
      outputFormat: "png",
      database: fixture.db,
      uploadDir,
      ownerId,
      links: [],
      localAdmission: true,
    },);

    expect(run,).rejects.toBeInstanceOf(HonkboxAdmissionError,);
    await run.catch(() => undefined);
    expect(ingestCalls.length,).toBe(0,);
    const after = await fixture.db.selectFrom("assets",).select("id",).where("owner_id", "=", ownerId,).execute();
    expect(after.length,).toBe(0,);
  });

  test("a live GPU ledger with no local slot submits once", async () => {
    const ownerId = await owner("hb-dispatch-honkbox-admitted",);
    runImpl = async (opts: realProvider.HonkboxDispatchOptions,) => {
      expect(opts.localAdmission,).toBe(false,);
      return runOutcome;
    };

    await withBytes(async () => {
      const outcome = await dispatch.dispatchHonkboxImageJob({
        endpoint: { baseUrl: BASE, },
        probe: gpuLedgerProbe(),
        prompt: "a portrait",
        outputFormat: "png",
        database: fixture.db,
        uploadDir,
        ownerId,
        links: [],
      },);

      expect(outcome.ok,).toBe(true,);
      expect(runCalls.length,).toBe(1,);
      expect(ingestCalls.length,).toBe(1,);
    },);
  });
},);
