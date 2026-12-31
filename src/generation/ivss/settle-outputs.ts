// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Settle a finished ComfyUI execution into fragment/scene outputs.
import type { Kysely, } from "kysely";
import { extensionForMime, mimeFromExtension, } from "../../assets/service/detect";
import { persistGeneratedImages, } from "../../assets/service/persist-generated";
import { AssetType, } from "../../db/enums";
import { AssetLinkEntity, } from "../../db/enums-content";
import { FragmentStatus, SceneStatus, } from "../../db/enums-generation";
import type { DB, } from "../../db/schema";
import { toDate, } from "../../utils/date";
import type { ComfyUIOutputFile, ComfyUIOutputKind, } from "../providers/comfyui";
import { pickVideoSink, } from "../providers/comfyui-poll";

/** H3 checkpoints and latent packages land in non-video output buckets. */
const LATENT_FILE_RE = /\.(latent|safetensors)$/i;

/** Download seam of the render client; the real client satisfies it. */
export interface SettleOutputClient {
  downloadFile(file: ComfyUIOutputFile,): Promise<Buffer>;
}

export interface SettleFragmentOutputsOptions {
  database: Kysely<DB>;
  /** Downloads the finished outputs. */
  client: SettleOutputClient;
  uploadDir: string;
  ownerId: string;
  fragmentId: string;
  sceneId: string;
  worldId: string;
  /** Key of the persisted filenames: the live run's video job id. */
  fileKey: string;
  /** Output references of the finished ComfyUI execution. */
  refs: Array<{ kind: ComfyUIOutputKind; file: ComfyUIOutputFile }>;
  /** Clock seam for `updated_at`; defaults to Date.now. */
  now?: () => number;
}

export interface FragmentOutputs {
  asset: { id: string; filename: string; mime_type: string };
  latentAssetId?: string;
}

/**
 * Settle a finished ComfyUI execution: download and persist the video clip
 * and latent package, then mark the fragment Completed and the scene Ready.
 * @throws The latent-gate error (status 502), the no-video-output error, and
 * any download or persistence failure.
 */
export async function settleFragmentOutputs(
  options: SettleFragmentOutputsOptions,
): Promise<FragmentOutputs> {
  const db = options.database;
  const now = options.now ?? Date.now;
  const timestamp = () => toDate(now(),).toISOString();

  const fragment = await db.selectFrom("scenario_fragments",).select("workflow_id",)
    .where("id", "=", options.fragmentId,).executeTakeFirstOrThrow();

  const latentRef = options.refs.find((ref,) => LATENT_FILE_RE.test(ref.file.filename,));

  // H2 mitigation (loud failure, not a silent null): every fragment
  // operation depends on the latent package for resume/retake, and
  // the fragment schema pins only workflow_id/hash — no opt-out
  // exists, so a missing latent fails the run unconditionally with a
  // named error before any asset is persisted. The gate is now the
  // safety net only: package_path capture (operator option (b),
  // 2026-11-19) serves a MiniMaxH3LQPackageSave package via GET
  // /view, and files-bucket entries are captured as before. The gate
  // fires only when the graph produced neither source.
  if (!latentRef) {
    const error = new Error(
      `latent_not_captured: fragment workflow ${fragment.workflow_id} completed without a captured latent package (.latent/.safetensors); ` +
        "the graph produced neither a files-bucket latent entry nor a package_path output. " +
        "Wire MiniMaxH3LQPackageSave (samples ← the sampled latent) into the fragment graph — loop-lore fetches its package via GET /view " +
        "(or, fallback, a wrapper node re-emitting the package as a ui files entry).",
    ) as Error & { status: number };

    error.status = 502;
    throw error;
  }

  const clipRef = pickVideoSink(options.refs,);
  if (!clipRef) { throw new Error("ComfyUI workflow produced no video output",); }
  const clipBuffer = await options.client.downloadFile(clipRef.file,);
  const mimeType = mimeFromExtension(clipRef.file.filename,);
  const extension = extensionForMime(mimeType,);
  const [persisted,] = await persistGeneratedImages({
    database: db,
    uploadDir: options.uploadDir,
    images: [clipBuffer,],
    mimeType,
    ownerId: options.ownerId,
    altText: `IVSS fragment ${options.fragmentId}`,
    links: [{ entityType: AssetLinkEntity.World, entityId: options.worldId, label: "ivss", },],
    assetType: "video",
    makeFilename: () => `${options.fragmentId}-${options.fileKey}.${extension}`,
  },);

  const asset = persisted?.asset;
  if (!asset) { throw new Error("IVSS video asset persistence failed",); }

  let latentAssetId: string | undefined;
  if (latentRef) {
    const latentBuffer = await options.client.downloadFile(latentRef.file,);
    const [latentPersisted,] = await persistGeneratedImages({
      database: db,
      uploadDir: options.uploadDir,
      images: [latentBuffer,],
      mimeType: "application/octet-stream",
      ownerId: options.ownerId,
      altText: `IVSS latent ${options.fragmentId}`,
      links: [],
      assetType: AssetType.Other,
      makeFilename: () => `${options.fragmentId}-${options.fileKey}.latent`,
    },);

    latentAssetId = latentPersisted?.asset.id;
  }

  await db.updateTable("scenario_fragments",).set({
    status: FragmentStatus.Completed,
    output_asset_id: asset.id,
    latent_asset_id: latentAssetId ?? null,
    updated_at: timestamp(),
  },).where("id", "=", options.fragmentId,).execute();

  await db.updateTable("scenario_scenes",).set({
    status: SceneStatus.Ready,
    generated_asset_id: asset.id,
    updated_at: timestamp(),
  },).where("id", "=", options.sceneId,).execute();

  return { asset, latentAssetId, };
}
