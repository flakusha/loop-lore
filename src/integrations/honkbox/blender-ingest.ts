// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 400
/** Blender-specific result ingest built on the shared honkbox artifact path. */

import {
  cleanupHonkboxArtifact,
  type DownloadedHonkboxArtifact,
  downloadHonkboxArtifactToTempFile,
  honkboxArtifactByteCap,
  HonkboxArtifactDeliveryUnavailableError,
  HonkboxArtifactValidationError,
} from "./artifacts";
import { HonkboxBlenderUnavailableError, } from "./blender";
import {
  type HonkboxProbeResult,
  isHonkboxFeatureEnabled,
  normalizeHonkboxBaseUrl,
} from "./capabilities";
import {
  type HonkboxJobEvent,
  selectHonkboxArtifact,
} from "./result-ingest";

/** Producer kind of the GLB a Blender job commits. */
export const HONKBOX_BLENDER_ARTIFACT_KIND = "model";

/** Options for {@link ingestBlenderJobArtifact}. */
export interface IngestBlenderJobArtifactOptions {
  /** `/v1`-inclusive honkbox base URL. */
  readonly baseUrl: string;
  /** Bearer credential, never surfaced in results or errors. */
  readonly apiKey?: string;
  /** Setup probe; Blender and artifact delivery must both be present. */
  readonly probe: HonkboxProbeResult | undefined;
  /** Registry id of the Blender job. */
  readonly jobId: string;
  /** `job_result` frames from the job's event stream (or jobs snapshot). */
  readonly frames: readonly HonkboxJobEvent[];
  /** Explicit artifact id when the job emitted several results. */
  readonly artifactId?: string;
  /** Optional lower byte ceiling, capped by provider limits. */
  readonly maxBytes?: number;
  /** Optional download deadline in milliseconds. */
  readonly timeoutMs?: number;
  /** Optional cancellation signal for the download. */
  readonly signal?: AbortSignal;
}

/** One staged Blender artifact; the caller owns its temp dir and must call
 * `cleanupHonkboxArtifact` once the bytes are persisted. */
export interface BlenderArtifactIngest {
  readonly jobId: string;
  readonly artifactId: string;
  readonly frame: HonkboxJobEvent;
  readonly downloaded: DownloadedHonkboxArtifact;
}

/** Errors (capability, transport, integrity) throw; a job with no model
 * result returns a structured non-success outcome. */
export type IngestBlenderJobArtifactOutcome =
  | { readonly ok: true; readonly ingest: BlenderArtifactIngest }
  | { readonly ok: false; readonly reason: "no-model-artifact"; readonly detail: string };

/** Select the GLB frame of a Blender job, never a preview or texture map. */
export function selectBlenderArtifact(
  frames: readonly HonkboxJobEvent[],
  opts: { readonly artifactId?: string } = {},
): HonkboxJobEvent | undefined {
  const selected = selectHonkboxArtifact(frames, {
    ...(opts.artifactId ? { artifactId: opts.artifactId, } : {}),
    artifactKind: HONKBOX_BLENDER_ARTIFACT_KIND,
  },);

  if (opts.artifactId !== undefined && selected?.artifactKind !== HONKBOX_BLENDER_ARTIFACT_KIND) {
    return undefined;
  }

  return selected;
}

/** Stage one Blender job's GLB through the shared artifact-download path.
 * No DB write happens here: the caller persists and then cleans up the temp dir. */
export async function ingestBlenderJobArtifact(
  opts: IngestBlenderJobArtifactOptions,
): Promise<IngestBlenderJobArtifactOutcome> {
  if (!isHonkboxFeatureEnabled(opts.probe, "blender",)) {
    throw new HonkboxBlenderUnavailableError('honkbox capability "blender" is not available',);
  }

  if (!isHonkboxFeatureEnabled(opts.probe, "artifactDelivery",)) {
    throw new HonkboxArtifactDeliveryUnavailableError(
      "honkbox capability artifactDelivery is not available",
    );
  }

  if (!opts.probe?.ok || !opts.probe.supported || !opts.probe.capabilities.storage.dataDirPresent) {
    throw new HonkboxArtifactDeliveryUnavailableError("honkbox storage.data_dir_present is false",);
  }

  const base = normalizeHonkboxBaseUrl(opts.baseUrl,);
  if (!base) {
    throw new HonkboxBlenderUnavailableError("honkbox baseUrl must not be blank",);
  }

  if (opts.maxBytes !== undefined && (!Number.isSafeInteger(opts.maxBytes,) || opts.maxBytes <= 0)) {
    throw new HonkboxArtifactValidationError("maxBytes must be a positive safe integer",);
  }

  const frame = selectBlenderArtifact(opts.frames, { artifactId: opts.artifactId, },);
  if (!frame?.artifactId) {
    return {
      ok: false,
      reason: "no-model-artifact",
      detail: `no model artifact recovered for Blender job ${opts.jobId}`,
    };
  }

  const capabilityCap = honkboxArtifactByteCap(opts.probe.capabilities,);
  const maxBytes = Math.min(capabilityCap, opts.maxBytes ?? capabilityCap,);
  const downloaded = await downloadHonkboxArtifactToTempFile(
    {
      baseUrl: base,
      ...(opts.apiKey ? { apiKey: opts.apiKey, } : {}),
      maxBytes,
      ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs, }),
    },
    frame.artifactId,
    opts.signal,
  );

  // A bad result must not leave a staged file behind.
  try {
    if (frame.sizeBytes !== undefined && frame.sizeBytes !== downloaded.sizeBytes) {
      throw new HonkboxArtifactValidationError(
        `artifact size ${String(downloaded.sizeBytes,)} does not match result ${String(frame.sizeBytes,)}`,
      );
    }

    if (frame.sha256 && frame.sha256.toLowerCase() !== downloaded.sha256) {
      throw new HonkboxArtifactValidationError("artifact sha256 does not match job_result",);
    }
  } catch (error) {
    await cleanupHonkboxArtifact(downloaded,);
    throw error;
  }

  return {
    ok: true,
    ingest: { jobId: opts.jobId, artifactId: frame.artifactId, frame, downloaded, },
  };
}
