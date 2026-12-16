// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Fixture guards for honkbox job/event ingest: job_result artifact refs,
 * events_dropped reconciliation, SSE resume cursors and malformed optional
 * fields. Payloads are static and responses are in-memory; no network.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { type HonkboxProbeSuccess, parseHonkboxCapabilities, } from "./capabilities";
import {
  ingestHonkboxJobResult,
  parseHonkboxJobEvent,
  parseSseEnvelope,
  reconcileJobArtifacts,
  selectHonkboxArtifact,
} from "./result-ingest";

/** Probe with the two delivery prerequisites the ingest asserts. */
function deliveryProbe(): HonkboxProbeSuccess {
  const parsed = parseHonkboxCapabilities({
    api_version: "v1",
    features: { artifact_delivery: true, },
    storage: { data_dir_present: true, },
  },);

  if (!parsed.ok) { throw new Error("delivery fixture did not parse",); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 1, };
}

/** Representative job_result frame with artifact metadata and annotations. */
const JOB_RESULT_FRAME = {
  event: "job_result",
  id: "job-42",
  kind: "image",
  model: "sdxl",
  started_at_ms: 1_700_000_000_000,
  interruptible: true,
  cancelled: false,
  step: 24,
  total_steps: 24,
  pct: 100,
  artifact_id: "art-1",
  sha256: "0123456789abcdef",
  size_bytes: 1024,
  artifact_name: "render.png",
  artifact_kind: "image",
  artifact_index: 0,
  artifact_primary: true,
  annotations: [
    { score: 0.93, classes: ["safe",], model_version: "nsfw-v2", },
    { score: 1.4, classes: ["bad",], model_version: "nsfw-v2", },
    { score: 0.4, classes: ["safe",], },
    null,
    "not-an-object",
  ],
} as const;

/** One SSE frame; `id:` is the honkbox resume cursor, not a data field. */
function sseFrame(event: string, data: unknown, cursor: number,): string {
  return `id: ${cursor}\nevent: ${event}\ndata: ${JSON.stringify(data,)}\n\n`;
}

describe("honkbox job/event fixture parsing", () => {
  test("a real-shaped job_result keeps artifact refs and drops bad annotations", () => {
    const event = parseHonkboxJobEvent(JOB_RESULT_FRAME,);
    expect(event,).toBeDefined();
    if (!event) { return; }

    expect(event.event,).toBe("job_result",);
    expect(event.id,).toBe("job-42",);
    expect(event.kind,).toBe("image",);
    expect(event.cancelled,).toBe(false,);
    expect(event.artifactId,).toBe("art-1",);
    expect(event.sha256,).toBe("0123456789abcdef",);
    expect(event.sizeBytes,).toBe(1024,);
    expect(event.artifactName,).toBe("render.png",);
    expect(event.artifactKind,).toBe("image",);
    expect(event.artifactIndex,).toBe(0,);
    expect(event.artifactPrimary,).toBe(true,);
    expect(event.annotations,).toEqual([
      { score: 0.93, classes: ["safe",], modelVersion: "nsfw-v2", },
    ],);

    expect(selectHonkboxArtifact([event,],)?.artifactId,).toBe("art-1",);
  });

  test("missing optional fields fail closed and malformed annotations degrade", () => {
    expect(
      parseHonkboxJobEvent({ event: "job_result", id: "job-42", cancelled: false, },),
    ).toBeUndefined();

    const progress = parseHonkboxJobEvent({ event: "job_progress", id: "job-42", step: 3, },);
    expect(progress?.step,).toBe(3,);
    expect(progress?.artifactId,).toBeUndefined();

    const badAnnotations = parseHonkboxJobEvent({
      ...JOB_RESULT_FRAME,
      annotations: { score: 0.9, },
    },);

    expect(badAnnotations?.artifactId,).toBe("art-1",);
    expect(badAnnotations?.annotations,).toBeUndefined();

    const annotationOnly = parseHonkboxJobEvent({
      event: "job_result",
      id: "job-42",
      cancelled: false,
      annotations: [{ score: 0.8, classes: [], model_version: "nsfw-v2", },],
    },);

    expect(annotationOnly?.annotations,).toHaveLength(1,);
    expect(annotationOnly?.artifactId,).toBeUndefined();
    if (annotationOnly) {
      expect(selectHonkboxArtifact([annotationOnly,],),).toBeUndefined();
    }
  });
});

describe("honkbox SSE gap and cursor fixtures", () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await createTestDb();
  },);

  afterAll(async () => {
    await destroyTestDb(db,);
  },);

  /** All cases stop before artifact download, so no fetch or upload dir is used. */
  function ingestFrames(
    frames: string,
    listJobs: () => Promise<unknown>,
    onEventId?: (id: string,) => void,
  ) {
    return ingestHonkboxJobResult({
      baseUrl: "http://localhost:1/v1",
      probe: deliveryProbe(),
      events: new Response(frames, {
        status: 200,
        headers: { "content-type": "text/event-stream", },
      },),
      jobId: "job-42",
      database: db.db,
      uploadDir: "unused-no-artifact-download",
      ownerId: "fixture-owner",
      links: [],
      listJobs,
      ...(onEventId ? { onEventId, } : {}),
    },);
  }

  test("events_dropped triggers snapshot reconcile and exposes each id cursor", async () => {
    const cursors: string[] = [];
    let snapshotCalls = 0;
    const outcome = await ingestFrames(
      sseFrame("job_registered", {
        event: "job_registered",
        id: "job-42",
        kind: "image",
        cancelled: false,
      }, 41,) +
        sseFrame("events_dropped", { reason: "buffer_overflow", }, 42,) +
        sseFrame("job_finished", {
          event: "job_finished",
          id: "job-42",
          cancelled: false,
          status: "succeeded",
        }, 43,),
      async () => {
        snapshotCalls += 1;
        return { object: "list", data: [], };
      },
      (id,) => {
        cursors.push(id,);
      },
    );

    expect(cursors,).toEqual(["41", "42", "43",],);
    expect(snapshotCalls,).toBe(1,);
    expect(outcome.ok,).toBe(false,);
    if (!outcome.ok) { expect(outcome.reason,).toBe("no-result",); }
  });

  test("a gap makes the jobs snapshot authoritative; no gap keeps the stream result", async () => {
    const snapshot = async () => ({
      object: "list",
      data: [{
        id: "job-42",
        kind: "image",
        artifacts: [{
          artifact_id: "snapshot-map",
          name: "scene.exr",
          kind: "map",
          index: 0,
          primary: true,
        },],
      },],
    });

    const dropped = await ingestFrames(
      sseFrame("job_result", {
        event: "job_result",
        id: "job-42",
        artifact_id: "stream-png",
        artifact_kind: "image",
        cancelled: false,
      }, 50,) +
        sseFrame("events_dropped", { reason: "buffer_overflow", }, 51,) +
        sseFrame("job_finished", {
          event: "job_finished",
          id: "job-42",
          cancelled: false,
          status: "succeeded",
        }, 52,),
      snapshot,
    );

    expect(dropped.ok,).toBe(false,);
    if (!dropped.ok) { expect(dropped.detail,).toContain("map",); }

    let snapshotCalls = 0;
    const intact = await ingestFrames(
      sseFrame("job_result", {
        event: "job_result",
        id: "job-42",
        artifact_id: "stream-map",
        artifact_kind: "map",
        cancelled: false,
      }, 60,) +
        sseFrame("job_finished", {
          event: "job_finished",
          id: "job-42",
          cancelled: false,
          status: "succeeded",
        }, 61,),
      async () => {
        snapshotCalls += 1;
        return snapshot();
      },
    );

    expect(snapshotCalls,).toBe(0,);
    expect(intact.ok,).toBe(false,);
    if (!intact.ok) { expect(intact.detail,).toContain("map",); }
  });
});

describe("honkbox parseSseEnvelope and reconcile fixtures", () => {
  test("parseSseEnvelope splits event, data lines, and last id cursor", () => {
    const envelope = parseSseEnvelope(
      "id: 7\nevent: job_result\ndata: alpha\ndata: second\nid: 9",
    );

    expect(envelope.event,).toBe("job_result",);
    expect(envelope.data,).toBe("alpha\nsecond",);
    expect(envelope.id,).toBe("9",);
  });

  test("parseSseEnvelope handles a frame without event or id", () => {
    const envelope = parseSseEnvelope("data: hello",);
    expect(envelope.event,).toBe("",);
    expect(envelope.data,).toBe("hello",);
    expect(envelope.id,).toBeUndefined();
  });

  test("reconcileJobArtifacts recovers artifacts from a jobs snapshot", async () => {
    const frames = await reconcileJobArtifacts({
      baseUrl: "http://localhost:1/v1",
      jobId: "job-42",
      listJobs: async () => ({
        object: "list",
        data: [{
          id: "job-42",
          artifacts: [{
            artifact_id: "art-1",
            name: "render.png",
            kind: "image",
            index: 0,
            primary: true,
          },],
        },],
      }),
    } as any,);

    expect(frames,).toHaveLength(1,);
    expect(frames[0]?.artifactId,).toBe("art-1",);
    expect(frames[0]?.artifactName,).toBe("render.png",);
    expect(frames[0]?.artifactKind,).toBe("image",);
  });

  test("reconcileJobArtifacts falls back to a legacy job row artifact", async () => {
    const frames = await reconcileJobArtifacts({
      baseUrl: "http://localhost:1/v1",
      jobId: "job-42",
      listJobs: async () => [{
        id: "job-42",
        artifact_id: "art-legacy",
        cancelled: false,
      },],
    } as any,);

    expect(frames,).toHaveLength(1,);
    expect(frames[0]?.event,).toBe("job_result",);
    expect(frames[0]?.artifactId,).toBe("art-legacy",);
  });

  test("reconcileJobArtifacts returns empty when the job is absent", async () => {
    const frames = await reconcileJobArtifacts({
      baseUrl: "http://localhost:1/v1",
      jobId: "missing",
      listJobs: async () => ({ object: "list", data: [], }),
    } as any,);

    expect(frames,).toEqual([],);
  });
});
