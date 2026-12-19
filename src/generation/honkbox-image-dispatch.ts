// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * One honkbox image-job dispatch: submit with artifact delivery, consume the
 * live job feed, and let the landed ingest contract persist every verified
 * artifact of the job. No new job, artifact, SSE or asset protocol lives here.
 */

import type { Kysely, } from "kysely";
import type { AssetLinkInput, } from "../assets/service/types";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import {
  HonkboxArtifactDeliveryUnavailableError,
  HonkboxArtifactValidationError,
} from "../integrations/honkbox/artifacts";
import {
  getHonkboxCapabilities,
  type HonkboxProbeResult,
  isHonkboxFeatureEnabled,
} from "../integrations/honkbox/capabilities";
import {
  type HonkboxEndpoint,
  resolveHonkboxEndpoint,
} from "../integrations/honkbox/endpoint";
import {
  cancelHonkboxJobOnAbort,
  HonkboxCapabilityUnavailableError,
  readHonkboxFramesResuming,
  runHonkboxImageJob,
} from "../integrations/honkbox/provider";
import { honkboxCustomProviderConfig, } from "../integrations/honkbox/provider-config";
import {
  ingestHonkboxJobResult,
  type IngestHonkboxJobResultOutcome,
} from "../integrations/honkbox/result-ingest";

const REQUIRED_FEATURES = ["jobs", "events", "artifactDelivery",] as const;

/** Capability-ready honkbox endpoint, or undefined when not configured. */
export interface HonkboxImageTarget {
  readonly endpoint: HonkboxEndpoint;
  readonly probe: HonkboxProbeResult;
}

/** Closed honkbox grid-sweep axis names (honkbox `GridAxisKind`). */
const HONKBOX_GRID_AXES = new Set(["sampler", "steps", "cfg", "seed", "model", "preset", "prompt",],);

/** Honkbox grid-sweep caps: at most 4 axes and 16 cells per sweep. */
export const HONKBOX_GRID_MAX_AXES = 4;
export const HONKBOX_GRID_MAX_CELLS = 16;

/** Validate grid axes before submission.
 * @param axes - requested axes, when a sweep was asked for
 * @throws {HonkboxArtifactValidationError} naming the violated cap
 */
function assertValidGridAxes(
  axes: DispatchHonkboxImageOptions["gridAxes"],
): void {
  if (!axes || axes.length === 0) { return; }
  if (axes.length > HONKBOX_GRID_MAX_AXES) {
    throw new HonkboxArtifactValidationError(
      `honkbox grid_axes declares ${axes.length} axes; at most ${HONKBOX_GRID_MAX_AXES} are supported`,
    );
  }

  const seen = new Set<string>();
  let cells = 1;
  for (const axis of axes) {
    if (!HONKBOX_GRID_AXES.has(axis.axis,)) {
      throw new HonkboxArtifactValidationError(`honkbox grid_axes axis "${axis.axis}" is not a supported axis`,);
    }

    if (seen.has(axis.axis,)) {
      throw new HonkboxArtifactValidationError(`honkbox grid_axes axis "${axis.axis}" is declared twice`,);
    }

    seen.add(axis.axis,);
    if (!Array.isArray(axis.values,) || axis.values.length === 0) {
      throw new HonkboxArtifactValidationError(`honkbox grid_axes axis "${axis.axis}" has no values`,);
    }

    cells *= axis.values.length;
    if (cells > HONKBOX_GRID_MAX_CELLS) {
      throw new HonkboxArtifactValidationError(
        `honkbox grid_axes sweep has more than ${HONKBOX_GRID_MAX_CELLS} cells`,
      );
    }
  }
}

/** Options for one honkbox image dispatch. */
export interface DispatchHonkboxImageOptions extends HonkboxImageTarget {
  readonly prompt: string;
  readonly negativePrompt?: string;
  readonly outputFormat: string;
  readonly size?: string;
  readonly width?: number;
  readonly height?: number;
  /** Image count (1-4 after the wire clamp); honkbox derives seed+i per image. */
  readonly n?: number;
  readonly samplerName?: string;
  readonly schedulerName?: string;
  readonly scheduler?: string;
  readonly cfgScale?: number;
  readonly steps?: number;
  readonly seed?: number;
  readonly enableHr?: boolean;
  readonly hrScale?: number;
  readonly denoise?: number;
  /** Forwarded to the wire mapper, which drops it with a warn (O1 gated). */
  readonly model?: string;
  /** Grid-sweep axes; when set, `n` is not sent. */
  readonly gridAxes?: readonly { readonly axis: string; readonly values: readonly (string | number)[] }[];
  readonly database: Kysely<DB>;
  readonly uploadDir: string;
  readonly ownerId: string;
  readonly links: readonly AssetLinkInput[];
  /** True when the calling route already holds a loop-lore scheduler slot.
   * Defaults to false: honkbox owns GPU admission on its own ledger. */
  readonly localAdmission?: boolean;
  /** Snapshot override for dropped-frame reconciliation. */
  readonly listJobs?: () => Promise<unknown>;
  /** Caller cancellation: aborting posts a honkbox job cancel and aborts downloads. */
  readonly signal?: AbortSignal;
}

/** @param opts - server config and database
 * @returns a probed honkbox target when all required flags are on
 */
export async function honkboxImageTarget(opts: {
  readonly config: Config;
  readonly database: Kysely<DB>;
},): Promise<HonkboxImageTarget | undefined> {
  const endpoint = await resolveHonkboxEndpoint(opts,);
  if (!endpoint) { return undefined; }

  const probe = await getHonkboxCapabilities({
    baseUrl: endpoint.baseUrl,
    ...(endpoint.apiKey ? { apiKey: endpoint.apiKey, } : {}),
  },);

  if (!probe.ok || !probe.supported) { return undefined; }
  if (REQUIRED_FEATURES.some((key,) => !isHonkboxFeatureEnabled(probe, key,))) { return undefined; }
  if (!probe.capabilities.storage.dataDirPresent) { return undefined; }

  return { endpoint, probe, };
}

/** Submit one job and ingest its single artifact into an asset row.
 * @param opts - endpoint, prompt, asset-store and link settings
 * @returns the landed ingest outcome (cancelled/failed/no-result never create an asset)
 * @throws {HonkboxCapabilityUnavailableError} when the live contract cannot serve the job
 * @throws {HonkboxArtifactDeliveryUnavailableError} when the response carries no job id
 */
export async function dispatchHonkboxImageJob(
  opts: DispatchHonkboxImageOptions,
): Promise<IngestHonkboxJobResultOutcome> {
  for (const key of REQUIRED_FEATURES) {
    if (!isHonkboxFeatureEnabled(opts.probe, key,)) {
      throw new HonkboxCapabilityUnavailableError(`honkbox capability "${key}" is not available`,);
    }
  }

  assertValidGridAxes(opts.gridAxes,);

  const config = honkboxCustomProviderConfig({ ...opts.endpoint, model: "default", },);
  const dispatchOpts = { config, probe: opts.probe, localAdmission: opts.localAdmission ?? false, };
  const submitted = await runHonkboxImageJob(dispatchOpts, {
    prompt: opts.prompt,
    n: opts.n ?? 1,
    ...(opts.size ? { size: opts.size, } : {}),
    ...(opts.width === undefined ? {} : { width: opts.width, }),
    ...(opts.height === undefined ? {} : { height: opts.height, }),
    outputFormat: opts.outputFormat,
    ...(opts.negativePrompt ? { negativePrompt: opts.negativePrompt, } : {}),
    ...(opts.samplerName ? { samplerName: opts.samplerName, } : {}),
    ...(opts.schedulerName ? { schedulerName: opts.schedulerName, } : {}),
    ...(opts.scheduler ? { scheduler: opts.scheduler, } : {}),
    ...(opts.cfgScale === undefined ? {} : { cfgScale: opts.cfgScale, }),
    ...(opts.steps === undefined ? {} : { steps: opts.steps, }),
    ...(opts.seed === undefined ? {} : { seed: opts.seed, }),
    ...(opts.enableHr === undefined ? {} : { enableHr: opts.enableHr, }),
    ...(opts.hrScale === undefined ? {} : { hrScale: opts.hrScale, }),
    ...(opts.denoise === undefined ? {} : { denoise: opts.denoise, }),
    ...(opts.model ? { model: opts.model, } : {}),
    ...(opts.gridAxes?.length ? { gridAxes: opts.gridAxes, } : {}),
  }, { artifactDelivery: true, },);

  const jobId = submitted.job_id ?? submitted.artifacts[0]?.job_id;
  if (!jobId) {
    throw new HonkboxArtifactDeliveryUnavailableError(
      "honkbox artifact-delivery response carried no job id",
    );
  }

  // Abort → honkbox-side cancel for this job id; disposed on completion so
  // a late abort after ingest cannot cancel an already-landed job.
  const disposeCancel = cancelHonkboxJobOnAbort(dispatchOpts, jobId, opts.signal,);
  try {
    return await ingestHonkboxJobResult({
      baseUrl: opts.endpoint.baseUrl,
      ...(opts.endpoint.apiKey ? { apiKey: opts.endpoint.apiKey, } : {}),
      probe: opts.probe,
      frames: readHonkboxFramesResuming(dispatchOpts,),
      jobId,
      database: opts.database,
      uploadDir: opts.uploadDir,
      ownerId: opts.ownerId,
      links: opts.links,
      ...(opts.listJobs ? { listJobs: opts.listJobs, } : {}),
      ...(opts.signal ? { signal: opts.signal, } : {}),
    },);
  } finally {
    disposeCancel();
  }
}
