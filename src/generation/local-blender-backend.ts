// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 301
/**
 * Local headless Blender backend: the honkbox-free implementation of the
 * Blender backend seam, over the existing probe/run bridge.
 *
 * One job stages its input asset under the app temp root, runs one serialized
 * Blender process per requested stage (the bridge runs one stage per process),
 * exports a GLB, then persists it through the shared model-asset path.
 *
 * Stage translation is deliberately limited to what the bridge can express
 * today (voxel-remesh, quadriflow, bake, export-glb). Texture attach, UV
 * packing and preview renders are typed request errors until their bridge
 * stages exist. Texture maps are produced by the recipe but not persisted in
 * phase 1 (the honkbox path persists the GLB only as well).
 */
import type { Kysely, } from "kysely";
import { createHash, randomUUID, } from "node:crypto";
import fs from "node:fs";
import { join, } from "node:path";
import { getAssetData, getOwnedAsset, } from "../assets/service";
import { linkAsset, } from "../assets/service/links";
import { type BlenderStage as BridgeStage, runBlenderJob, } from "../blender/bridge";
import { discoverBlender, } from "../blender/discovery";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import type { BlenderJobRequest, BlenderStage as WireStage, } from "../integrations/honkbox/blender";
import { findBinary, } from "../services/external-server-utils";
import { appTmpRoot, } from "../test-utils/tmp-root";
import {
  type BlenderBackend,
  type BlenderBackendCapabilities,
  type BlenderBackendCollectResult,
  BlenderBackendInvalidRequestError,
  type BlenderBackendJobOptions,
  BlenderBackendUnavailableError,
} from "./blender-backend";
import { persistBlenderGlb, } from "./blender-glb-persistence";

/** Default per-stage process timeout; a request's timeout_secs can only lower it. */
const LOCAL_BLENDER_TIMEOUT_MS = 10 * 60 * 1000;

/** Wire stage -> bridge stage. Anything absent is a typed request error. */
const BRIDGE_STAGE: Partial<Record<WireStage["op"], BridgeStage>> = {
  voxel_remesh: "voxel-remesh",
  quadriflow: "quadriflow",
  bake: "bake",
  export_glb: "export-glb",
};

/** Constructor options; config carries the operator's binary override. */
export interface LocalBlenderBackendOptions {
  readonly config: Config;
  /** Absolute path to the operator-provisioned bpy recipe (never HTTP input). */
  readonly scriptPath: string;
  /** Test seam: binary path override; production resolves PATH/common dirs. */
  readonly binary?: string;
  /** Test seam: discovery replacement; production uses the cached probe. */
  readonly discover?: typeof discoverBlender;
  /** Per-stage process timeout override (tests use a short one). */
  readonly timeoutMs?: number;
}

interface LocalBlenderJob {
  readonly workdir: string;
  readonly inputPath: string;
  readonly steps: readonly { readonly stage: BridgeStage; readonly params: Record<string, unknown> }[];
  readonly timeoutMs: number;
  /** Kills the running bridge process and stops the stage loop. */
  readonly controller: AbortController;
  cancelled: boolean;
  finished: boolean;
}

/** In-flight jobs; phase 1 jobs are synchronous within one route call. */
const jobs = new Map<string, LocalBlenderJob>();

/** Test seam: drop every in-flight job record. */
export function __resetLocalBlenderJobs(): void {
  jobs.clear();
}

/**
 * Translate one wire stage, refusing what the bridge cannot express.
 * @param stage - wire stage from the typed Blender request
 * @returns the bridge stage plus its sanitized params
 * @throws {BlenderBackendInvalidRequestError} when the bridge has no stage for it
 */
function toBridgeStep(stage: WireStage,): { stage: BridgeStage; params: Record<string, unknown> } {
  const bridgeStage = BRIDGE_STAGE[stage.op];
  if (!bridgeStage) {
    throw new BlenderBackendInvalidRequestError(
      `local Blender backend does not support stage "${stage.op}" yet`,
    );
  }

  switch (stage.op) {
    case "voxel_remesh":
      return { stage: bridgeStage, params: { voxel_size: stage.voxel_size, }, };
    case "quadriflow":
      return { stage: bridgeStage, params: { target_faces: stage.target_faces, }, };
    case "bake":
      return { stage: bridgeStage, params: { maps: [...stage.maps,], resolution: stage.resolution, }, };
    default:
      return { stage: bridgeStage, params: {}, };
  }
}

/**
 * Reject a request the local contract cannot honour before any staging.
 * @param request - the typed Blender request
 * @throws {BlenderBackendInvalidRequestError} on an unsupported manifest, stage set, output or input
 */
function assertRequest(request: BlenderJobRequest,): void {
  if (request.manifest !== 1) {
    throw new BlenderBackendInvalidRequestError("manifest must be 1",);
  }

  if (!Array.isArray(request.stages,) || request.stages.length === 0) {
    throw new BlenderBackendInvalidRequestError("stages must be a non-empty array",);
  }

  if (request.output?.format !== "glb") {
    throw new BlenderBackendInvalidRequestError(
      `local Blender backend exports glb only, got "${request.output?.format ?? ""}"`,
    );
  }

  if (!request.input?.asset_id) {
    throw new BlenderBackendInvalidRequestError("input.asset_id is required",);
  }

  if (!["glb", "obj", "ply",].includes(request.input.format,)) {
    throw new BlenderBackendInvalidRequestError(`unsupported input format "${request.input.format}"`,);
  }
}

/**
 * Resolve the request's input asset to bytes. Owner-scoped: another user's
 * asset id reads as not found. The honkbox asset_id is a content hash, so a
 * 64-hex id also matches the owner's assets by content_hash (generated assets
 * store a null hash when dedupe is off, so the id lookup runs first).
 */
async function resolveInputAsset(
  database: Kysely<DB>,
  uploadDir: string,
  ownerId: string,
  assetId: string,
): Promise<Buffer> {
  try {
    const owned = await getOwnedAsset(database, assetId, ownerId,);
    if (owned) {
      const bytes = await getAssetData(database, owned.id, uploadDir,);
      if (bytes) { return bytes; }
    }

    if (/^[0-9a-f]{64}$/.test(assetId,)) {
      const row = await database
        .selectFrom("assets",)
        .select("id",)
        .where("owner_id", "=", ownerId,)
        .where("content_hash", "=", assetId,)
        .executeTakeFirst();

      if (row) {
        const bytes = await getAssetData(database, row.id, uploadDir,);
        if (bytes) { return bytes; }
      }
    }
  } catch (error) {
    // ponytail: encrypted inputs need a chat key the route does not carry yet;
    // add a chatKey option when the route has one.
    throw new BlenderBackendInvalidRequestError(
      `cannot stage input asset: ${error instanceof Error ? error.message : String(error,)}`,
    );
  }

  throw new BlenderBackendInvalidRequestError(`input asset ${assetId} was not found`,);
}

/** sha256 of one file, read once. */
async function hashFile(path: string,): Promise<{ bytes: Buffer; sha256: string }> {
  const bytes = await fs.promises.readFile(path,);
  return { bytes, sha256: createHash("sha256",).update(bytes,).digest("hex",), };
}

export class LocalBlenderBackend implements BlenderBackend {
  readonly id = "local" as const;
  readonly #opts: LocalBlenderBackendOptions;

  constructor(opts: LocalBlenderBackendOptions,) {
    this.#opts = opts;
  }

  async capabilities(): Promise<BlenderBackendCapabilities> {
    const binaryPath = this.#opts.config.integrations.blender.binaryPath;
    const binary = this.#opts.binary;
    let snapshot;
    try {
      snapshot = await (this.#opts.discover ?? discoverBlender)({
        findBinary: () => binary ?? findBinary("blender", { binaryPath: binaryPath === "" ? null : binaryPath, },),
      },);
    } catch (error) {
      return { available: false, reason: error instanceof Error ? error.message : String(error,), };
    }

    return {
      available: snapshot.ok,
      ...(snapshot.ok ? {} : { reason: snapshot.message || "Blender binary is unavailable", }),
      ...(snapshot.version === null ? {} : { blenderVersion: snapshot.version, }),
      stages: snapshot.stages,
    };
  }

  async submit(
    request: BlenderJobRequest,
    options: BlenderBackendJobOptions,
  ): Promise<{ jobId: string }> {
    assertRequest(request,);
    const steps = request.stages.map(toBridgeStep,);
    const input = await resolveInputAsset(
      options.database,
      options.uploadDir,
      options.ownerId,
      request.input.asset_id,
    );

    const digest = createHash("sha256",).update(input,).digest("hex",);
    if (request.input.sha256 && digest !== request.input.sha256) {
      throw new BlenderBackendInvalidRequestError(
        `input asset digest ${digest} does not match the requested sha256 ${request.input.sha256}`,
      );
    }

    const workdir = fs.mkdtempSync(join(appTmpRoot("blender-local",), "job-",),);
    try {
      fs.mkdirSync(join(workdir, "out",), { mode: 0o700, },);
      const inputPath = join(workdir, `input.${request.input.format}`,);
      fs.writeFileSync(inputPath, input, { mode: 0o600, },);

      const jobId = randomUUID();
      const requested = request.params?.timeout_secs;
      const timeoutMs = requested !== undefined && requested > 0
        ? Math.min(requested * 1000, this.#opts.timeoutMs ?? LOCAL_BLENDER_TIMEOUT_MS,)
        : this.#opts.timeoutMs ?? LOCAL_BLENDER_TIMEOUT_MS;

      jobs.set(jobId, {
        workdir,
        inputPath,
        steps,
        timeoutMs,
        controller: new AbortController(),
        cancelled: false,
        finished: false,
      },);

      return { jobId, };
    } catch (error) {
      fs.rmSync(workdir, { recursive: true, force: true, },);
      throw error;
    }
  }

  async collect(
    jobId: string,
    options: BlenderBackendJobOptions,
  ): Promise<BlenderBackendCollectResult> {
    const job = jobs.get(jobId,);
    if (!job) {
      return { ok: false, reason: "failed", detail: `unknown local Blender job ${jobId}`, };
    }

    try {
      let current = job.inputPath;
      let exported = false;
      for (const [index, step,] of job.steps.entries()) {
        if (job.cancelled) {
          return { ok: false, reason: "cancelled", detail: `local Blender job ${jobId} was cancelled`, };
        }

        const outputPath = step.stage === "export-glb"
          ? join(job.workdir, "model.glb",)
          : join(job.workdir, "out", `stage-${index}.blend`,);

        const result = await runBlenderJob({
          scriptPath: this.#opts.scriptPath,
          stage: step.stage,
          params: { ...step.params, inputPath: current, outputPath, },
          ...(this.#opts.binary === undefined ? {} : { binary: this.#opts.binary, }),
          timeoutMs: job.timeoutMs,
          signal: job.controller.signal,
          instanceId: "blender-local",
        },);

        if (job.cancelled) {
          return { ok: false, reason: "cancelled", detail: `local Blender job ${jobId} was cancelled`, };
        }

        if (!result.ok) {
          if (result.status === "invalid") {
            throw new BlenderBackendUnavailableError(result.message,);
          }

          if (result.status === "unavailable") {
            throw new BlenderBackendUnavailableError(result.message,);
          }

          if (result.status === "timeout") {
            return {
              ok: false,
              reason: "failed",
              detail: `local Blender job ${jobId} timed out after ${job.timeoutMs}ms`,
            };
          }

          return { ok: false, reason: "failed", detail: result.message, };
        }

        current = outputPath;
        if (step.stage === "export-glb") { exported = true; }
      }

      if (job.cancelled) {
        return { ok: false, reason: "cancelled", detail: `local Blender job ${jobId} was cancelled`, };
      }

      if (!exported) {
        const result = await runBlenderJob({
          scriptPath: this.#opts.scriptPath,
          stage: "export-glb",
          params: { inputPath: current, outputPath: join(job.workdir, "model.glb",), },
          ...(this.#opts.binary === undefined ? {} : { binary: this.#opts.binary, }),
          timeoutMs: job.timeoutMs,
          signal: job.controller.signal,
          instanceId: "blender-local",
        },);

        if (job.cancelled) {
          return { ok: false, reason: "cancelled", detail: `local Blender job ${jobId} was cancelled`, };
        }

        if (!result.ok) {
          return { ok: false, reason: "failed", detail: result.message, };
        }
      }

      const modelPath = join(job.workdir, "model.glb",);
      if (!fs.existsSync(modelPath,)) {
        return {
          ok: false,
          reason: "failed",
          detail: `local Blender job ${jobId} produced no exported GLB`,
        };
      }

      const { bytes, sha256, } = await hashFile(modelPath,);
      const persisted = await persistBlenderGlb({
        database: options.database,
        uploadDir: options.uploadDir,
        ownerId: options.ownerId,
        altText: `blender-local job ${jobId}`,
        staged: {
          artifactId: sha256,
          path: modelPath,
          sha256,
          sizeBytes: bytes.byteLength,
          contentType: "model/gltf-binary",
        },
      },);

      if (!persisted.ok) { return persisted; }

      for (const link of options.links) {
        await linkAsset({ database: options.database, assetId: persisted.asset.id, link, },);
      }

      return persisted;
    } finally {
      job.finished = true;
      jobs.delete(jobId,);
      fs.rmSync(job.workdir, { recursive: true, force: true, },);
    }
  }

  async cancel(jobId: string,): Promise<boolean> {
    const job = jobs.get(jobId,);
    if (!job || job.finished) { return false; }
    job.cancelled = true;
    // Aborts the running bridge process (process-group kill); the stage loop
    // also stops between stages.
    job.controller.abort();
    return true;
  }
}
