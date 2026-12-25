// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The Blender GLB consumer must store real bytes as a model asset and drop
 * the staged temp file; a job with no model result must write nothing.
 */
import { afterAll, afterEach, describe, expect, test, } from "bun:test";
import { createHash, randomUUID, } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { HonkboxArtifactValidationError, } from "../integrations/honkbox/artifacts";
import { HONKBOX_BLENDER_ARTIFACT_KIND, } from "../integrations/honkbox/blender-ingest";
import { type HonkboxProbeSuccess, parseHonkboxCapabilities, } from "../integrations/honkbox/capabilities";
import { type HonkboxJobEvent, } from "../integrations/honkbox/result-ingest";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { insertUsers, } from "../test-utils/insert-helpers";
import { BlenderGlbValidationError, persistBlenderGlb, persistHonkboxBlenderGlb, } from "./blender-glb-persistence";

const GLB = Buffer.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0,],);
const scratchRoot = join(process.cwd(), ".tmp", "glb-persistence-tests",);
mkdirSync(scratchRoot, { recursive: true, mode: 0o700, },);
const dirs: string[] = [];
const servers: Bun.Server<never>[] = [];
const fixtures: TestDb[] = [];

afterEach(() => {
  for (const server of servers.splice(0,)) { server.stop(true,); }
},);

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

/** Live probe with the Blender job and artifact-delivery features on. */
function liveProbe(): HonkboxProbeSuccess {
  const parsed = parseHonkboxCapabilities({
    api_version: "v1",
    features: { jobs: true, blender: true, artifact_delivery: true, },
    storage: { data_dir_present: true, },
    formats: { read: [], write: [], limits: { body_bytes: 1_048_576, }, },
    openapi: "/v1/openapi.json",
    models: "/v1/models",
  },);

  if (!parsed.ok) { throw new Error(parsed.error,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 0, };
}

/** One model frame with bytes matching the advertised digest and size. */
function resultFrame(
  artifactId: string,
  kind: string,
  bytes: Buffer<ArrayBuffer>,
): HonkboxJobEvent {
  return {
    event: "job_result",
    cancelled: false,
    artifactId,
    artifactKind: kind,
    artifactIndex: 0,
    artifactPrimary: true,
    sha256: createHash("sha256",).update(bytes,).digest("hex",),
    sizeBytes: bytes.byteLength,
  };
}

/** Serve one artifact body with the chosen content type on an OS-assigned port. */
function serving(contentType: string,): string {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(GLB, { headers: { "content-type": contentType, }, },),
  },);

  servers.push(server,);
  return `http://127.0.0.1:${String(server.port,)}/v1`;
}

describe("persistHonkboxBlenderGlb", () => {
  test("stores the delivered GLB as a model asset", async () => {
    const { db, ownerId, } = await makeDb();
    const uploadDir = makeUploadDir();
    const result = await persistHonkboxBlenderGlb({
      database: db,
      uploadDir,
      ownerId,
      ingest: {
        baseUrl: serving("model/gltf-binary",),
        probe: liveProbe(),
        jobId: "blender-glb-1",
        frames: [resultFrame("glb-1", HONKBOX_BLENDER_ARTIFACT_KIND, GLB,),],
      },
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.artifactId,).toBe("glb-1",);
    expect(result.asset.asset_type,).toBe("model",);
    expect(result.asset.mime_type,).toBe("model/gltf-binary",);
    expect(result.sizeBytes,).toBe(GLB.byteLength,);
    expect(readFileSync(join(uploadDir, result.asset.storage_path,),),).toEqual(GLB,);

    const rows = await db.selectFrom("assets",).selectAll().where("id", "=", result.asset.id,).execute();
    expect(rows,).toHaveLength(1,);
    expect(rows[0]!.owner_id,).toBe(ownerId,);
  });

  test("writes nothing when the job has no model artifact", async () => {
    const { db, ownerId, } = await makeDb();
    const result = await persistHonkboxBlenderGlb({
      database: db,
      uploadDir: makeUploadDir(),
      ownerId,
      ingest: {
        baseUrl: serving("model/gltf-binary",),
        probe: liveProbe(),
        jobId: "blender-no-model",
        frames: [resultFrame("png-1", "image", GLB,),],
      },
    },);

    expect(result,).toEqual({
      ok: false,
      reason: "no-model-artifact",
      detail: expect.stringContaining("blender-no-model",),
    },);

    expect(await db.selectFrom("assets",).selectAll().execute(),).toHaveLength(0,);
  });

  test("refuses a non-model content type before any asset write", async () => {
    const { db, ownerId, } = await makeDb();
    let failure: unknown;
    try {
      await persistHonkboxBlenderGlb({
        database: db,
        uploadDir: makeUploadDir(),
        ownerId,
        ingest: {
          baseUrl: serving("image/png",),
          probe: liveProbe(),
          jobId: "blender-bad-mime",
          frames: [resultFrame("glb-2", HONKBOX_BLENDER_ARTIFACT_KIND, GLB,),],
        },
      },);
    } catch (error) {
      failure = error;
    }

    expect(failure,).toBeInstanceOf(HonkboxArtifactValidationError,);
    expect(await db.selectFrom("assets",).selectAll().execute(),).toHaveLength(0,);
  });
});

describe("persistBlenderGlb", () => {
  test("stores a backend-staged GLB as a model asset", async () => {
    const { db, ownerId, } = await makeDb();
    const uploadDir = makeUploadDir();
    const stagedPath = join(makeUploadDir(), "staged.glb",);
    writeFileSync(stagedPath, GLB,);
    const sha256 = createHash("sha256",).update(GLB,).digest("hex",);

    const result = await persistBlenderGlb({
      database: db,
      uploadDir,
      ownerId,
      staged: {
        artifactId: sha256,
        path: stagedPath,
        sha256,
        sizeBytes: GLB.byteLength,
        contentType: "model/gltf-binary",
      },
      altText: "local Blender export",
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.artifactId,).toBe(sha256,);
    expect(result.asset.asset_type,).toBe("model",);
    expect(readFileSync(join(uploadDir, result.asset.storage_path,),),).toEqual(GLB,);
  });

  test("refuses a staged size mismatch before any asset write", async () => {
    const { db, ownerId, } = await makeDb();
    const stagedPath = join(makeUploadDir(), "staged.glb",);
    writeFileSync(stagedPath, GLB,);
    let failure: unknown;

    try {
      await persistBlenderGlb({
        database: db,
        uploadDir: makeUploadDir(),
        ownerId,
        staged: {
          artifactId: "stale",
          path: stagedPath,
          sha256: createHash("sha256",).update(GLB,).digest("hex",),
          sizeBytes: GLB.byteLength + 1,
          contentType: "model/gltf-binary",
        },
        altText: "local Blender export",
      },);
    } catch (error) {
      failure = error;
    }

    expect(failure,).toBeInstanceOf(BlenderGlbValidationError,);
    expect(await db.selectFrom("assets",).selectAll().execute(),).toHaveLength(0,);
  });
});
