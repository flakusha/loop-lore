// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for the kind-aware, multi-artifact honkbox result ingest.
 *
 * Resource contract (parallel-safe): every test owns a unique user row (`hb-kind-*`), its own
 * `mkdtemp` upload sandbox under the repo-local gitignored `.tmp/`, its own
 * `LOOP_LORE_TMP_ROOT` (so the artifact download dirs of one test cannot collide with another
 * test`s) and its own mock fetch. The DB is in-memory and per file, the artifact download temp
 * dir is unique per download, and the `globalThis.fetch` mock is restored in a `finally` (tests
 * inside one file run in order).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { createHash, } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, } from "node:fs";
import { join, resolve, } from "node:path";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { stagedArtifactContains, } from "../../test-utils/honkbox-artifact-leak";
import { honkboxDeliveryProbe as deliveryProbe, } from "../../test-utils/honkbox-job-event-fixtures";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import {
  HONKBOX_ARTIFACT_KIND_RULES,
  honkboxArtifactKindRule,
  selectHonkboxArtifactFrames,
} from "./artifact-selection";
import { HonkboxArtifactValidationError, } from "./artifacts";
import { type HonkboxJobEvent, ingestHonkboxJobResult, } from "./result-ingest";

describe("artifact kind rules", () => {
  test("consumable kinds map to asset types with MIME families", () => {
    expect(honkboxArtifactKindRule("image",),).toEqual({ assetType: "image", mimePrefix: "image/", },);
    expect(honkboxArtifactKindRule("preview",)?.assetType,).toBe("image",);
    expect(honkboxArtifactKindRule("model",),).toEqual({ assetType: "model", mimePrefix: "model/", },);
    expect(Object.keys(HONKBOX_ARTIFACT_KIND_RULES,).sort(),).toEqual([
      "image",
      "model",
      "preview",
    ],);
  });

  test("unconsumable and prototype-shaped kinds resolve to undefined", () => {
    expect(honkboxArtifactKindRule("map",),).toBeUndefined();
    expect(honkboxArtifactKindRule("constructor",),).toBeUndefined();
    expect(honkboxArtifactKindRule("",),).toBeUndefined();
  });
});

const originalFetch = globalThis.fetch;

/** Repo-local gitignored scratch root for per-test sandboxes. */
const SANDBOX_ROOT = resolve(import.meta.dir, "../../../.tmp",);
mkdirSync(SANDBOX_ROOT, { recursive: true, },);

afterAll(() => {
  globalThis.fetch = originalFetch;
},);

/** Swap globalThis.fetch for the duration of `fn`.
 * @param handler - mock fetch handler
 * @param fn - body that runs under the mock
 * @returns the body result
 */
async function withMockFetch(
  handler: (url: string, init?: RequestInit,) => Response | Promise<Response>,
  fn: () => Promise<void>,
): Promise<void> {
  globalThis.fetch =
    (async (url: string | URL | Request, init?: RequestInit,) =>
      handler(String(url,), init as RequestInit | undefined,)) as typeof fetch;

  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

describe("selectHonkboxArtifactFrames", () => {
  // Pure selection units: no DB, no filesystem, no globals.
  test("groups every frame of the primary frame's kind", () => {
    const frames: HonkboxJobEvent[] = [
      {
        event: "job_result",
        cancelled: false,
        artifactId: "a",
        artifactKind: "image",
        artifactIndex: 0,
        artifactPrimary: true,
      },
      { event: "job_result", cancelled: false, artifactId: "b", artifactKind: "image", artifactIndex: 1, },
      { event: "job_result", cancelled: false, artifactId: "c", artifactKind: "image", artifactIndex: 2, },
    ];

    expect(selectHonkboxArtifactFrames(frames, {},).map((frame,) => frame.artifactId),).toEqual([
      "a",
      "b",
      "c",
    ],);
  });

  test("a requested kind wins over the kind of the primary frame", () => {
    const frames: HonkboxJobEvent[] = [
      {
        event: "job_result",
        cancelled: false,
        artifactId: "glb",
        artifactKind: "model",
        artifactIndex: 0,
        artifactPrimary: true,
      },
      { event: "job_result", cancelled: false, artifactId: "png", artifactKind: "image", artifactIndex: 1, },
    ];

    expect(
      selectHonkboxArtifactFrames(frames, { artifactKind: "image", },).map((frame,) => frame.artifactId),
    ).toEqual(["png",],);

    expect(
      selectHonkboxArtifactFrames(frames, { artifactKind: "map", },),
    ).toEqual([],);
  });

  test("frames without kind metadata keep the legacy single-frame selection", () => {
    const frames: HonkboxJobEvent[] = [
      { event: "job_result", cancelled: false, artifactId: "a", },
      { event: "job_result", cancelled: false, artifactId: "b", },
    ];

    expect(selectHonkboxArtifactFrames(frames, {},).map((frame,) => frame.artifactId),).toEqual(["a",],);
  });

  test("an explicit artifact id wins and a missing id falls back", () => {
    const frames: HonkboxJobEvent[] = [
      { event: "job_result", cancelled: false, artifactId: "a", artifactKind: "image", artifactIndex: 0, },
      { event: "job_result", cancelled: false, artifactId: "b", artifactKind: "image", artifactIndex: 1, },
    ];

    expect(
      selectHonkboxArtifactFrames(frames, { artifactId: "b", },).map((frame,) => frame.artifactId),
    ).toEqual(["b",],);

    expect(
      selectHonkboxArtifactFrames(frames, { artifactId: "missing", },).map((frame,) => frame.artifactId),
    ).toEqual(["a", "b",],);
  });
});

describe("ingestHonkboxJobResult with artifact kinds", () => {
  let fixture: TestDb;
  let uploadDir: string;
  /** The private temp root this file owns: the ingest artifact dirs land under
   * it, so the leak assertion cannot see another test`s dirs. */
  let tmpRoot: string;
  /** The env value to restore after the file (undefined when it was unset). */
  const previousTmpRoot = process.env.LOOP_LORE_TMP_ROOT;

  beforeAll(async () => {
    fixture = await createTestDb();
  },);

  afterAll(async () => {
    await destroyTestDb(fixture,);
  },);

  beforeEach(() => {
    uploadDir = mkdtempSync(join(SANDBOX_ROOT, "hb-kind-",),);
    tmpRoot = mkdtempSync(join(SANDBOX_ROOT, "hb-tmp-root-",),);
    process.env.LOOP_LORE_TMP_ROOT = tmpRoot;
  },);

  afterEach(() => {
    rmSync(uploadDir, { recursive: true, force: true, },);
    rmSync(tmpRoot, { recursive: true, force: true, },);
    if (previousTmpRoot === undefined) {
      delete process.env.LOOP_LORE_TMP_ROOT;
    } else {
      process.env.LOOP_LORE_TMP_ROOT = previousTmpRoot;
    }
  },);

  /** @param db - test database
   * @param username - login to look up
   * @returns the user id
   */
  async function ownerIdFor(db: TestDb["db"], username: string,): Promise<string> {
    return (await db.selectFrom("users",).select("id",).where(
      "username",
      "=",
      username,
    ).executeTakeFirstOrThrow()).id;
  }

  /** @param jobId - unique job id
   * @returns three image frames plus id-routed bytes for the mock fetch
   */
  function imageJobFixture(jobId: string,) {
    const ids = [`${jobId}-a`, `${jobId}-b`, `${jobId}-c`,];
    const bytes = ids.map((id,) => Buffer.from(`${id}-bytes`,));
    const hashes = bytes.map((value,) => createHash("sha256",).update(value,).digest("hex",));
    const frames = ids.map((artifactId, index,) => ({
      event: "job_result",
      id: jobId,
      artifact_id: artifactId,
      artifact_name: `final_0${index}.png`,
      artifact_kind: "image",
      artifact_index: index,
      artifact_primary: index === 0,
      size_bytes: bytes[index]!.length,
      sha256: hashes[index]!,
    }));

    return {
      ids,
      hashes,
      frames,
      stream: [
        ...frames.map((frame,) => `event: job_result\ndata: ${JSON.stringify(frame,)}\n\n`),
        `event: job_finished\ndata: ${JSON.stringify({ id: jobId, },)}\n\n`,
      ].join("",),
      fetchFor: (url: string,) => {
        const id = decodeURIComponent(
          url.split("/artifacts/", 2,)[1]?.split("/", 1,)[0] ?? "",
        );

        const index = ids.indexOf(id,);
        const value = bytes[index < 0 ? 0 : index]!;
        return new Response(value, {
          headers: {
            "content-type": "image/png",
            "content-range": `bytes 0-${value.length - 1}/${value.length}`,
          },
        },);
      },
    };
  }

  test("a multi-image job persists every image of the kind", async () => {
    // Owns: the "hb-kind-multi" user row, one upload sandbox and one mock artifact fetch.
    await insertUsers(fixture.db, "hb-kind-multi", "Honkbox Kind Multi",);
    const ownerId = await ownerIdFor(fixture.db, "hb-kind-multi",);
    const { ids, hashes, stream, fetchFor, } = imageJobFixture("job-kind-multi",);

    await withMockFetch(fetchFor, async () => {
      const outcome = await ingestHonkboxJobResult({
        baseUrl: "http://127.0.0.1:9010/v1",
        probe: deliveryProbe(),
        events: new Response(stream,),
        jobId: "job-kind-multi",
        database: fixture.db,
        uploadDir,
        ownerId,
        links: [],
        listJobs: async () => [],
      },);

      expect(outcome.ok,).toBe(true,);
      if (!outcome.ok) { return; }
      expect(outcome.artifacts.map((artifact,) => artifact.artifactId),).toEqual(ids,);
      expect(outcome.artifacts.map((artifact,) => artifact.sha256),).toEqual(hashes,);
      expect(outcome.artifacts.map((artifact,) => artifact.kind),).toEqual(["image", "image", "image",],);
      expect(outcome.artifactId,).toBe(ids[0]!,);
      expect(outcome.sha256,).toBe(hashes[0]!,);
      expect(outcome.asset.asset_type,).toBe("image",);

      const rows = await fixture.db.selectFrom("assets",).selectAll().where(
        "owner_id",
        "=",
        ownerId,
      ).execute();

      expect(rows.length,).toBe(3,);
      expect(rows.every((row,) => row.asset_type === "image"),).toBe(true,);
    },);
  });

  test("ingests from a frames source without an events response", async () => {
    // Owns: the "hb-frames-src" user row, one upload sandbox and one mock artifact fetch.
    await insertUsers(fixture.db, "hb-frames-src", "Honkbox Frames Source",);
    const ownerId = await ownerIdFor(fixture.db, "hb-frames-src",);
    const jobId = "job-frames-src";
    const bytes = Buffer.from("frames-source-bytes",);
    const hash = createHash("sha256",).update(bytes,).digest("hex",);
    const seenIds: string[] = [];
    async function* frames(): AsyncGenerator<{ event: string; data: string; id?: string }> {
      yield {
        event: "job_result",
        id: "evt-1",
        data: JSON.stringify({
          id: jobId,
          artifact_id: "art-frames",
          artifact_kind: "image",
          artifact_primary: true,
          size_bytes: bytes.length,
          sha256: hash,
        },),
      };

      yield { event: "job_finished", id: "evt-2", data: JSON.stringify({ id: jobId, },), };
    }

    await withMockFetch(
      () =>
        new Response(bytes, {
          headers: {
            "content-type": "image/png",
            "content-range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
          },
        },),
      async () => {
        const outcome = await ingestHonkboxJobResult({
          baseUrl: "http://127.0.0.1:9010/v1",
          probe: deliveryProbe(),
          frames: frames(),
          jobId,
          database: fixture.db,
          uploadDir,
          ownerId,
          links: [],
          listJobs: async () => [],
          onEventId: (id,) => {
            seenIds.push(id,);
          },
        },);

        expect(outcome.ok,).toBe(true,);
        expect(seenIds,).toEqual(["evt-1", "evt-2",],);
      },
    );
  });

  test("a kind the store cannot consume is never written as an image", async () => {
    // Owns: the "hb-kind-map" user row, one upload sandbox and one mock artifact fetch.
    await insertUsers(fixture.db, "hb-kind-map", "Honkbox Kind Map",);
    const ownerId = await ownerIdFor(fixture.db, "hb-kind-map",);
    const jobId = "job-kind-map";
    const bytes = Buffer.from("exr-bytes",);
    const hash = createHash("sha256",).update(bytes,).digest("hex",);
    const frame = {
      event: "job_result",
      id: jobId,
      artifact_id: "map-exr",
      artifact_name: "final_00.exr",
      artifact_kind: "map",
      artifact_index: 0,
      artifact_primary: true,
      size_bytes: bytes.length,
      sha256: hash,
    };

    await withMockFetch(() =>
      new Response(bytes, {
        headers: {
          "content-type": "image/x-exr",
          "content-range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
        },
      },), async () => {
      const outcome = await ingestHonkboxJobResult({
        baseUrl: "http://127.0.0.1:9010/v1",
        probe: deliveryProbe(),
        events: new Response(`event: job_result\ndata: ${JSON.stringify(frame,)}\n\n`,),
        jobId,
        database: fixture.db,
        uploadDir,
        ownerId,
        links: [],
        listJobs: async () => [],
      },);

      expect(outcome.ok,).toBe(false,);
      if (outcome.ok) { return; }
      expect(outcome.reason,).toBe("no-result",);
      expect(outcome.detail,).toContain("map",);

      const rows = await fixture.db.selectFrom("assets",).selectAll().where(
        "owner_id",
        "=",
        ownerId,
      ).execute();

      expect(rows.length,).toBe(0,);
    },);
  });

  test("a legacy job without kind metadata still persists one asset", async () => {
    // Owns: the "hb-kind-legacy" user row, one upload sandbox and one mock artifact fetch.
    await insertUsers(fixture.db, "hb-kind-legacy", "Honkbox Kind Legacy",);
    const ownerId = await ownerIdFor(fixture.db, "hb-kind-legacy",);
    const jobId = "job-kind-legacy";
    const bytes = Buffer.from("legacy-bytes",);
    const hash = createHash("sha256",).update(bytes,).digest("hex",);
    const frames = [
      { event: "job_result", id: jobId, artifact_id: "legacy-a", size_bytes: bytes.length, sha256: hash, },
      { event: "job_result", id: jobId, artifact_id: "legacy-b", size_bytes: bytes.length, sha256: hash, },
    ];

    await withMockFetch(() =>
      new Response(bytes, {
        headers: {
          "content-type": "image/png",
          "content-range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
        },
      },), async () => {
      const outcome = await ingestHonkboxJobResult({
        baseUrl: "http://127.0.0.1:9010/v1",
        probe: deliveryProbe(),
        events: new Response(
          frames.map((frame,) => `event: job_result\ndata: ${JSON.stringify(frame,)}\n\n`).join("",),
        ),
        jobId,
        database: fixture.db,
        uploadDir,
        ownerId,
        links: [],
        listJobs: async () => [],
      },);

      expect(outcome.ok,).toBe(true,);
      if (!outcome.ok) { return; }
      expect(outcome.artifacts.length,).toBe(1,);
      expect(outcome.artifactId,).toBe("legacy-a",);
      expect(outcome.artifacts[0]?.kind,).toBeUndefined();
      expect(outcome.asset.asset_type,).toBe("image",);
    },);
  });

  test("a kind that contradicts the content type is refused", async () => {
    // Owns: the "hb-kind-mismatch" user row, one upload sandbox and one mock artifact fetch.
    await insertUsers(fixture.db, "hb-kind-mismatch", "Honkbox Kind Mismatch",);
    const ownerId = await ownerIdFor(fixture.db, "hb-kind-mismatch",);
    const jobId = "job-kind-mismatch";
    const bytes = Buffer.from("model-claimed-bytes",);
    const hash = createHash("sha256",).update(bytes,).digest("hex",);
    const frame = {
      event: "job_result",
      id: jobId,
      artifact_id: "mismatch-a",
      artifact_kind: "model",
      artifact_index: 0,
      artifact_primary: true,
      size_bytes: bytes.length,
      sha256: hash,
    };

    await withMockFetch(() =>
      new Response(bytes, {
        headers: {
          "content-type": "image/png",
          "content-range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
        },
      },), async () => {
      await expect(ingestHonkboxJobResult({
        baseUrl: "http://127.0.0.1:9010/v1",
        probe: deliveryProbe(),
        events: new Response(`event: job_result\ndata: ${JSON.stringify(frame,)}\n\n`,),
        jobId,
        database: fixture.db,
        uploadDir,
        ownerId,
        links: [],
        listJobs: async () => [],
      },),).rejects.toThrow(HonkboxArtifactValidationError,);

      const rows = await fixture.db.selectFrom("assets",).selectAll().where(
        "owner_id",
        "=",
        ownerId,
      ).execute();

      expect(rows.length,).toBe(0,);
    },);
  });

  test("a kind that names an object property is not consumable", async () => {
    // Owns: the "hb-kind-proto" user row, one upload sandbox and one mock artifact fetch.
    await insertUsers(fixture.db, "hb-kind-proto", "Honkbox Kind Proto",);
    const ownerId = await ownerIdFor(fixture.db, "hb-kind-proto",);
    const jobId = "job-kind-proto";
    const bytes = Buffer.from("proto-bytes",);
    const hash = createHash("sha256",).update(bytes,).digest("hex",);
    const frame = {
      event: "job_result",
      id: jobId,
      artifact_id: "proto-a",
      artifact_kind: "constructor",
      artifact_index: 0,
      artifact_primary: true,
      size_bytes: bytes.length,
      sha256: hash,
    };

    await withMockFetch(() =>
      new Response(bytes, {
        headers: {
          "content-type": "image/png",
          "content-range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
        },
      },), async () => {
      const outcome = await ingestHonkboxJobResult({
        baseUrl: "http://127.0.0.1:9010/v1",
        probe: deliveryProbe(),
        events: new Response(`event: job_result\ndata: ${JSON.stringify(frame,)}\n\n`,),
        jobId,
        database: fixture.db,
        uploadDir,
        ownerId,
        links: [],
        listJobs: async () => [],
      },);

      expect(outcome.ok,).toBe(false,);
      if (outcome.ok) { return; }
      expect(outcome.reason,).toBe("no-result",);

      const rows = await fixture.db.selectFrom("assets",).selectAll().where(
        "owner_id",
        "=",
        ownerId,
      ).execute();

      expect(rows.length,).toBe(0,);
    },);
  });

  test("a corrupt later artifact leaves no asset row and no temp dir behind", async () => {
    // Owns: the "hb-kind-corrupt" user row, one upload sandbox and two mock artifact fetches.
    await insertUsers(fixture.db, "hb-kind-corrupt", "Honkbox Kind Corrupt",);
    const ownerId = await ownerIdFor(fixture.db, "hb-kind-corrupt",);
    const jobId = "job-kind-corrupt";
    const bytes = Buffer.from("hb-corrupt-marker-1204",);
    const hash = createHash("sha256",).update(bytes,).digest("hex",);
    const frames = [
      {
        event: "job_result",
        id: jobId,
        artifact_id: "corrupt-a",
        artifact_kind: "image",
        artifact_index: 0,
        artifact_primary: true,
        size_bytes: bytes.length,
        sha256: hash,
      },
      {
        event: "job_result",
        id: jobId,
        artifact_id: "corrupt-b",
        artifact_kind: "image",
        artifact_index: 1,
        size_bytes: bytes.length,
        sha256: "0".repeat(64,),
      },
    ];

    let downloads = 0;
    await withMockFetch(() => {
      downloads += 1;
      return new Response(bytes, {
        headers: {
          "content-type": "image/png",
          "content-range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
        },
      },);
    }, async () => {
      await expect(ingestHonkboxJobResult({
        baseUrl: "http://127.0.0.1:9010/v1",
        probe: deliveryProbe(),
        events: new Response(
          frames.map((frame,) => `event: job_result\ndata: ${JSON.stringify(frame,)}\n\n`).join("",),
        ),
        jobId,
        database: fixture.db,
        uploadDir,
        ownerId,
        links: [],
        listJobs: async () => [],
      },),).rejects.toThrow(HonkboxArtifactValidationError,);

      // Both artifacts were fetched and validated before the first write.
      expect(downloads,).toBe(2,);

      // Marker bytes identify this test's staged dirs; foreign dirs are ignored.
      expect(stagedArtifactContains(appTmpRoot("honkbox",), bytes.toString(),),).toBe(false,);

      const rows = await fixture.db.selectFrom("assets",).selectAll().where(
        "owner_id",
        "=",
        ownerId,
      ).execute();

      expect(rows.length,).toBe(0,);
    },);
  });

  /** @param text - SSE frames to stream
   * @returns a live response plus a counter of underlying reader cancellations
   */
  function trackedEvents(text: string,): { events: Response; cancellations: () => number } {
    let cancellations = 0;
    const events = new Response(
      new ReadableStream<Uint8Array>({
        start(controller,) {
          controller.enqueue(new TextEncoder().encode(text,),);
        },
        cancel() {
          cancellations += 1;
        },
      },),
    );

    return { events, cancellations: () => cancellations, };
  }

  test("cancels the live event stream after a job_finished frame", async () => {
    await insertUsers(fixture.db, "hb-kind-cancel-success", "Honkbox Kind Cancel Success",);
    const ownerId = await ownerIdFor(fixture.db, "hb-kind-cancel-success",);
    const jobId = "job-kind-cancel-success";
    const { ids, stream, fetchFor, } = imageJobFixture(jobId,);
    const { events, cancellations, } = trackedEvents(stream,);

    await withMockFetch(fetchFor, async () => {
      const outcome = await ingestHonkboxJobResult({
        baseUrl: "http://127.0.0.1:9010/v1",
        probe: deliveryProbe(),
        events,
        jobId,
        database: fixture.db,
        uploadDir,
        ownerId,
        links: [],
        listJobs: async () => [],
      },);

      expect(outcome.ok,).toBe(true,);
      if (!outcome.ok) { return; }
      expect(outcome.artifactId,).toBe(ids[0]!,);
      expect(cancellations(),).toBe(1,);
    },);
  });

  test("cancels the live event stream on an early job_cancelled return", async () => {
    const jobId = "job-kind-cancel-early";
    const { events, cancellations, } = trackedEvents(
      `event: job_cancelled\ndata: ${JSON.stringify({ id: jobId, cancelled: true, },)}\n\n`,
    );

    const outcome = await ingestHonkboxJobResult({
      baseUrl: "http://127.0.0.1:9010/v1",
      probe: deliveryProbe(),
      events,
      jobId,
      database: fixture.db,
      uploadDir,
      ownerId: "hb-kind-cancel-early",
      links: [],
      listJobs: async () => [],
    },);

    expect(outcome.ok,).toBe(false,);
    if (outcome.ok) { return; }
    expect(outcome.reason,).toBe("cancelled",);
    expect(cancellations(),).toBe(1,);
  });
});
