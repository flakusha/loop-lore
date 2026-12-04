// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The honkbox Blender consumer the typed client lacked: stage the job's GLB
 * and persist it through the asset service, then drop the staged bytes.
 */
import type { Kysely, } from "kysely";
import { readFile, } from "node:fs/promises";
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

/** Named non-success outcome; capability/transport failures throw. */
export type PersistHonkboxBlenderGlbResult =
  | { ok: true; asset: AssetRecord; artifactId: string; sizeBytes: number }
  | { ok: false; reason: "no-model-artifact"; detail: string };

/**
 * Persist one Blender job's GLB as a model asset and clean up the staged file.
 * @param opts - asset target, owner and Blender ingest options
 * @returns the stored asset, or a named no-model-artifact outcome
 * @throws {HonkboxArtifactValidationError|Error} On MIME/integrity failure; gate and transport failures propagate from ingest.
 */
export async function persistHonkboxBlenderGlb(
  opts: PersistHonkboxBlenderGlbOptions,
): Promise<PersistHonkboxBlenderGlbResult> {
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

    const mimeError = validateMimeType(downloaded.contentType,);
    if (mimeError) { throw new HonkboxArtifactValidationError(mimeError,); }

    // ponytail: createAsset still takes a Buffer, so the staged GLB is read
    // once here; add a streaming store seam if models outgrow the byte cap.
    const bytes = await readFile(downloaded.path,);
    if (bytes.byteLength !== downloaded.sizeBytes) {
      throw new HonkboxArtifactValidationError("staged Blender artifact size changed while reading",);
    }

    const { asset, } = await createAsset({
      database: opts.database,
      uploadDir: opts.uploadDir,
      input: {
        ownerId: opts.ownerId,
        filename: `${downloaded.sha256}.glb`,
        mimeType: downloaded.contentType,
        assetType: AssetType.Model,
        sizeBytes: bytes.byteLength,
        buffer: bytes,
        contentHash: downloaded.sha256,
        dedupe: false,
        altText: `honkbox blender job ${jobId}`,
      },
    },);

    return { ok: true, asset, artifactId, sizeBytes: bytes.byteLength, };
  } finally {
    await cleanupHonkboxArtifact(downloaded,);
  }
}
