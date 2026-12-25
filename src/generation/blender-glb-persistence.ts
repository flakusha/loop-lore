// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Blender GLB persistence shared by the backends: validate a staged GLB and
 * store it through the asset service as a model asset. The honkbox wrapper
 * adds artifact ingest and staged-dir cleanup; the local backend feeds the
 * file it exported.
 */
import type { Kysely, } from "kysely";
import fs from "node:fs";
import { type AssetRecord, createAsset, validateMimeType, } from "../assets/service";
import { AssetType, } from "../db/enums";
import type { DB, } from "../db/schema";
import { honkboxArtifactKindRule, } from "../integrations/honkbox/artifact-selection";
import {
  cleanupHonkboxArtifact,
  HonkboxArtifactValidationError,
} from "../integrations/honkbox/artifacts";
import {
  HONKBOX_BLENDER_ARTIFACT_KIND,
  ingestBlenderJobArtifact,
  type IngestBlenderJobArtifactOptions,
} from "../integrations/honkbox/blender-ingest";

/** Persistence inputs on top of the staged Blender artifact options. */
export interface PersistHonkboxBlenderGlbOptions {
  readonly database: Kysely<DB>;
  readonly uploadDir: string;
  readonly ownerId: string;
  readonly ingest: IngestBlenderJobArtifactOptions;
}

/** One backend-produced GLB already on local disk. */
export interface StagedBlenderGlb {
  /** Backend artifact identity: honkbox artifact id, or the GLB's sha256 locally. */
  readonly artifactId: string;
  readonly path: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly contentType: string;
}

/** Shared persistence inputs for any backend's staged GLB. */
export interface PersistBlenderGlbOptions {
  readonly database: Kysely<DB>;
  readonly uploadDir: string;
  readonly ownerId: string;
  readonly staged: StagedBlenderGlb;
  /** Alt text recorded on the model asset, naming the producing backend. */
  readonly altText: string;
}

/** Named non-success outcome; capability/transport failures throw. */
export type PersistBlenderGlbResult =
  | { ok: true; asset: AssetRecord; artifactId: string; sizeBytes: number }
  | { ok: false; reason: "no-model-artifact"; detail: string };

/** A staged artifact failed MIME or size validation before any asset write. */
export class BlenderGlbValidationError extends Error {
  /** */
  constructor(message: string,) {
    super(message,);
    this.name = "BlenderGlbValidationError";
  }
}

/**
 * Persist one staged GLB as a model asset. The caller owns staging and
 * cleanup; this only validates and stores.
 * @param opts - asset target and the staged GLB
 * @returns the stored asset
 * @throws {BlenderGlbValidationError} On MIME or size-integrity failure
 */
export async function persistBlenderGlb(
  opts: PersistBlenderGlbOptions,
): Promise<PersistBlenderGlbResult> {
  const { staged, } = opts;
  const mimeError = validateMimeType(staged.contentType,);
  if (mimeError) { throw new BlenderGlbValidationError(mimeError,); }

  // ponytail: createAsset still takes a Buffer, so the staged GLB is read
  // once here; add a streaming store seam if models outgrow the byte cap.
  const bytes = await fs.promises.readFile(staged.path,);
  if (bytes.byteLength !== staged.sizeBytes) {
    throw new BlenderGlbValidationError("staged Blender artifact size changed while reading",);
  }

  const { asset, } = await createAsset({
    database: opts.database,
    uploadDir: opts.uploadDir,
    input: {
      ownerId: opts.ownerId,
      filename: `${staged.sha256}.glb`,
      mimeType: staged.contentType,
      assetType: AssetType.Model,
      sizeBytes: bytes.byteLength,
      buffer: bytes,
      contentHash: staged.sha256,
      dedupe: false,
      altText: opts.altText,
    },
  },);

  return { ok: true, asset, artifactId: staged.artifactId, sizeBytes: bytes.byteLength, };
}

/**
 * Persist one honkbox Blender job's GLB and clean up the staged file.
 * @param opts - asset target, owner and Blender ingest options
 * @returns the stored asset, or a named no-model-artifact outcome
 * @throws {HonkboxArtifactValidationError|BlenderGlbValidationError} On MIME/integrity failure; gate and transport failures propagate from ingest.
 */
export async function persistHonkboxBlenderGlb(
  opts: PersistHonkboxBlenderGlbOptions,
): Promise<PersistBlenderGlbResult> {
  const staged = await ingestBlenderJobArtifact(opts.ingest,);
  if (!staged.ok) { return { ok: false, reason: staged.reason, detail: staged.detail, }; }

  const { artifactId, downloaded, jobId, } = staged.ingest;
  try {
    const rule = honkboxArtifactKindRule(HONKBOX_BLENDER_ARTIFACT_KIND,);
    if (rule && !downloaded.contentType.startsWith(rule.mimePrefix,)) {
      throw new HonkboxArtifactValidationError(
        `artifact kind ${HONKBOX_BLENDER_ARTIFACT_KIND} does not match content type ${downloaded.contentType}`,
      );
    }

    return await persistBlenderGlb({
      database: opts.database,
      uploadDir: opts.uploadDir,
      ownerId: opts.ownerId,
      altText: `honkbox blender job ${jobId}`,
      staged: {
        artifactId,
        path: downloaded.path,
        sha256: downloaded.sha256,
        sizeBytes: downloaded.sizeBytes,
        contentType: downloaded.contentType,
      },
    },);
  } finally {
    await cleanupHonkboxArtifact(downloaded,);
  }
}
