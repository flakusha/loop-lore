// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * The local Blender backend over fake binaries (never a real Blender):
 * capability probe, submit validation, collect/persist/link, cancel and the
 * error taxonomy.
 */
import { afterAll, afterEach, beforeEach, expect, test, } from "bun:test";
import { createHash, randomUUID, } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { createAsset, } from "../assets/service";
import { __resetBlenderLocks, } from "../blender/bridge";
import { resetBlenderDiscovery, } from "../blender/discovery";
import type { Config, } from "../config/schema";
import { AssetType, } from "../db/enums";
import type { BlenderJobRequest, } from "../integrations/honkbox/blender";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { insertUsers, } from "../test-utils/insert-helpers";
import {
  BlenderBackendInvalidRequestError,
  type BlenderBackendJobOptions,
} from "./blender-backend";
import { __resetLocalBlenderJobs, LocalBlenderBackend, } from "./local-blender-backend";

const GLB = Buffer.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0,],);
const GLB_SHA = createHash("sha256",).update(GLB,).digest("hex",);
const scratchRoot = join(process.cwd(), ".tmp", "local-blender-tests",);
mkdirSync(scratchRoot, { recursive: true, mode: 0o700, },);

const dirs: string[] = [];
const fixtures: TestDb[] = [];
let dir: string;
let recipe: string;

afterAll(async () => {
  for (const entry of dirs) { rmSync(entry, { recursive: true, force: true, },); }
  for (const fixture of fixtures) { await destroyTestDb(fixture,); }
},);

beforeEach(() => {
  dir = mkdtempSync(join(scratchRoot, "case-",),);
  dirs.push(dir,);
  recipe = join(dir, "recipe.py",);
  writeFileSync(recipe, "# fake recipe\n",);
  resetBlenderDiscovery();
  __resetLocalBlenderJobs();
  __resetBlenderLocks();
},);

afterEach(() => {
  resetBlenderDiscovery();
  __resetLocalBlenderJobs();
  __resetBlenderLocks();
},);

function writeStub(name: string, body: string,): string {
  const path = join(dir, name,);
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { encoding: "utf8", mode: 0o755, },);
  return path;
}

const PROBE_BRANCH = `case " $* " in
  *" --python-expr "*) echo 'BLENDER_CAP={"version":"4.5.15 LTS","stages":["bake","export-glb"]}'; exit 0;;
esac`;

const WRITE_OUTPUT = `for last; do :; done
out=$(printf '%s' "$last" | sed -n 's/.*"outputPath":"\\([^"]*\\)".*/\\1/p')
mkdir -p "$(dirname "$out")"
printf '\\147\\154\\124\\106\\002\\000\\000\\000\\014\\000\\000\\000' > "$out"`;

const successStub = () => writeStub("blender-ok.sh", `${PROBE_BRANCH}\n${WRITE_OUTPUT}\nexit 0`,);

function makeConfig(uploadDir: string,): Config {
  return {
    integrations: { blender: { backend: "local", binaryPath: "", }, },
    assets: { uploadDir, },
  } as unknown as Config;
}

function makeUploadDir(): string {
  const uploadDir = mkdtempSync(join(scratchRoot, "upload-",),);
  dirs.push(uploadDir,);
  return uploadDir;
}

async function makeDb(): Promise<{ db: TestDb["db"]; ownerId: string }> {
  const db = await createTestDb();
  fixtures.push(db,);
  const ownerId = randomUUID();
  await insertUsers(db.db, `u-${ownerId}`, "U", { id: ownerId, } as never,);
  return { db: db.db, ownerId, };
}

async function seedInput(
  db: TestDb["db"],
  uploadDir: string,
  ownerId: string,
): Promise<string> {
  const { asset, } = await createAsset({
    database: db,
    uploadDir,
    input: {
      ownerId,
      filename: "input.glb",
      mimeType: "model/gltf-binary",
      assetType: AssetType.Model,
      sizeBytes: GLB.byteLength,
      buffer: GLB,
      dedupe: false,
    },
  },);

  return asset.id;
}

function request(assetId: string, overrides: Partial<BlenderJobRequest> = {},): BlenderJobRequest {
  return {
    manifest: 1,
    input: { asset_id: assetId, format: "glb", sha256: GLB_SHA, },
    stages: [{ op: "export_glb", },],
    engine: { blender_version: "4.5.15", },
    output: { format: "glb", max_bytes: 1024, },
    ...overrides,
  };
}

function jobOptions(
  db: TestDb["db"],
  uploadDir: string,
  ownerId: string,
  links: BlenderBackendJobOptions["links"] = [],
): BlenderBackendJobOptions {
  return { database: db, uploadDir, ownerId, links, };
}

test("capabilities report the pinned probe's stages and version", async () => {
  const backend = new LocalBlenderBackend({
    config: makeConfig(makeUploadDir(),),
    scriptPath: recipe,
    binary: successStub(),
  },);

  const capabilities = await backend.capabilities();
  expect(capabilities.available,).toBe(true,);
  expect(capabilities.blenderVersion,).toBe("4.5.15",);
  expect(capabilities.stages,).toEqual(["bake", "export-glb",],);
});

test("capabilities refuse an unpinned Blender version", async () => {
  const stub = writeStub(
    "blender-old.sh",
    `echo 'BLENDER_CAP={"version":"4.4.0","stages":[]}'`,
  );

  const backend = new LocalBlenderBackend({
    config: makeConfig(makeUploadDir(),),
    scriptPath: recipe,
    binary: stub,
  },);

  const capabilities = await backend.capabilities();
  expect(capabilities.available,).toBe(false,);
  expect(capabilities.reason,).toContain("4.4.0",);
});

test("submit refuses malformed manifests, stages and outputs", async () => {
  const { db, ownerId, } = await makeDb();
  const uploadDir = makeUploadDir();
  const assetId = await seedInput(db, uploadDir, ownerId,);
  const backend = new LocalBlenderBackend({
    config: makeConfig(uploadDir,),
    scriptPath: recipe,
    binary: successStub(),
  },);

  const options = jobOptions(db, uploadDir, ownerId,);

  await expect(backend.submit(request(assetId, { manifest: 2 as unknown as 1, },), options,),)
    .rejects.toBeInstanceOf(BlenderBackendInvalidRequestError,);

  await expect(backend.submit(request(assetId, { stages: [], },), options,),)
    .rejects.toBeInstanceOf(BlenderBackendInvalidRequestError,);

  await expect(backend.submit(request(assetId, { output: { format: "obj", max_bytes: 1024, }, },), options,),)
    .rejects.toBeInstanceOf(BlenderBackendInvalidRequestError,);
});

test("submit refuses a stage the bridge cannot express", async () => {
  const { db, ownerId, } = await makeDb();
  const uploadDir = makeUploadDir();
  const assetId = await seedInput(db, uploadDir, ownerId,);
  const backend = new LocalBlenderBackend({
    config: makeConfig(uploadDir,),
    scriptPath: recipe,
    binary: successStub(),
  },);

  await expect(
    backend.submit(
      request(assetId, { stages: [{ op: "attach_texture", image_id: "img", node: "Base Color", },], },),
      jobOptions(db, uploadDir, ownerId,),
    ),
  ).rejects.toBeInstanceOf(BlenderBackendInvalidRequestError,);
});

test("submit refuses an input asset the owner does not have", async () => {
  const { db, ownerId, } = await makeDb();
  const uploadDir = makeUploadDir();
  const backend = new LocalBlenderBackend({
    config: makeConfig(uploadDir,),
    scriptPath: recipe,
    binary: successStub(),
  },);

  await expect(backend.submit(request(randomUUID(),), jobOptions(db, uploadDir, ownerId,),),)
    .rejects.toBeInstanceOf(BlenderBackendInvalidRequestError,);
});

test("submit refuses an input digest mismatch", async () => {
  const { db, ownerId, } = await makeDb();
  const uploadDir = makeUploadDir();
  const assetId = await seedInput(db, uploadDir, ownerId,);
  const backend = new LocalBlenderBackend({
    config: makeConfig(uploadDir,),
    scriptPath: recipe,
    binary: successStub(),
  },);

  await expect(
    backend.submit(
      request(assetId, { input: { asset_id: assetId, format: "glb", sha256: "a".repeat(64,), }, },),
      jobOptions(db, uploadDir, ownerId,),
    ),
  ).rejects.toBeInstanceOf(BlenderBackendInvalidRequestError,);
});

test("collect runs the stages, persists the GLB and links it", async () => {
  const { db, ownerId, } = await makeDb();
  const uploadDir = makeUploadDir();
  const assetId = await seedInput(db, uploadDir, ownerId,);
  const backend = new LocalBlenderBackend({
    config: makeConfig(uploadDir,),
    scriptPath: recipe,
    binary: successStub(),
  },);

  const links = [{ entityType: "chat" as const, entityId: "chat-1", label: "generated", },];
  const options = jobOptions(db, uploadDir, ownerId, links,);
  const { jobId, } = await backend.submit(
    request(assetId, {
      stages: [{ op: "bake", maps: ["normal",], resolution: 64, }, { op: "export_glb", },],
    },),
    options,
  );

  const result = await backend.collect(jobId, options,);
  expect(result.ok,).toBe(true,);
  if (!result.ok) { return; }
  expect(result.asset.asset_type,).toBe("model",);
  expect(result.asset.mime_type,).toBe("model/gltf-binary",);

  const stored = readFileSync(join(uploadDir, result.asset.storage_path,),);
  expect(stored,).toEqual(GLB,);

  const assetLinks = await db.selectFrom("asset_links",).selectAll().execute();
  expect(assetLinks,).toContainEqual(
    expect.objectContaining({ asset_id: result.asset.id, entity_type: "chat", entity_id: "chat-1", },),
  );
});

test("cancel before collect stops the job and persists nothing", async () => {
  const { db, ownerId, } = await makeDb();
  const uploadDir = makeUploadDir();
  const assetId = await seedInput(db, uploadDir, ownerId,);
  const backend = new LocalBlenderBackend({
    config: makeConfig(uploadDir,),
    scriptPath: recipe,
    binary: successStub(),
  },);

  const options = jobOptions(db, uploadDir, ownerId,);
  const { jobId, } = await backend.submit(request(assetId,), options,);

  expect(await backend.cancel(jobId,),).toBe(true,);
  const result = await backend.collect(jobId, options,);
  expect(result,).toEqual({ ok: false, reason: "cancelled", detail: expect.stringContaining(jobId,), },);
  const models = await db.selectFrom("assets",).selectAll().where("asset_type", "=", "model",).execute();
  expect(models.map((row,) => row.id),).toEqual([assetId,],);
});

test("cancel refuses an unknown job", async () => {
  const backend = new LocalBlenderBackend({
    config: makeConfig(makeUploadDir(),),
    scriptPath: recipe,
    binary: successStub(),
  },);

  expect(await backend.cancel("nope",),).toBe(false,);
});

test("a nonzero exit is a failed job carrying the stderr tail", async () => {
  const { db, ownerId, } = await makeDb();
  const uploadDir = makeUploadDir();
  const assetId = await seedInput(db, uploadDir, ownerId,);
  const backend = new LocalBlenderBackend({
    config: makeConfig(uploadDir,),
    scriptPath: recipe,
    binary: writeStub("blender-fail.sh", `echo boom >&2\nexit 3`,),
  },);

  const options = jobOptions(db, uploadDir, ownerId,);
  const { jobId, } = await backend.submit(request(assetId,), options,);

  const result = await backend.collect(jobId, options,);
  expect(result.ok,).toBe(false,);
  if (result.ok) { return; }
  expect(result.reason,).toBe("failed",);
  expect(result.detail,).toContain("exited with 3",);
  expect(result.detail,).toContain("boom",);
});

test("a process timeout is a failed job", async () => {
  const { db, ownerId, } = await makeDb();
  const uploadDir = makeUploadDir();
  const assetId = await seedInput(db, uploadDir, ownerId,);
  const backend = new LocalBlenderBackend({
    config: makeConfig(uploadDir,),
    scriptPath: recipe,
    binary: writeStub("blender-slow.sh", `sleep 5`,),
    timeoutMs: 200,
  },);

  const options = jobOptions(db, uploadDir, ownerId,);
  const { jobId, } = await backend.submit(request(assetId,), options,);

  const result = await backend.collect(jobId, options,);
  expect(result.ok,).toBe(false,);
  if (result.ok) { return; }
  expect(result.reason,).toBe("failed",);
  expect(result.detail,).toContain("timed out",);
});

test("a job that exports no GLB persists nothing", async () => {
  const { db, ownerId, } = await makeDb();
  const uploadDir = makeUploadDir();
  const assetId = await seedInput(db, uploadDir, ownerId,);
  const backend = new LocalBlenderBackend({
    config: makeConfig(uploadDir,),
    scriptPath: recipe,
    binary: writeStub("blender-silent.sh", `exit 0`,),
  },);

  const options = jobOptions(db, uploadDir, ownerId,);
  const { jobId, } = await backend.submit(request(assetId,), options,);

  const result = await backend.collect(jobId, options,);
  expect(result.ok,).toBe(false,);
  if (result.ok) { return; }
  expect(result.detail,).toContain("no exported GLB",);
  const models = await db.selectFrom("assets",).selectAll().where("asset_type", "=", "model",).execute();
  expect(models.map((row,) => row.id),).toEqual([assetId,],);
});
