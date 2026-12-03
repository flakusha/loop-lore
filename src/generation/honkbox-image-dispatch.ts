// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * One honkbox image-job dispatch: submit with artifact delivery, consume the
 * live job feed, and let the landed ingest contract persist exactly one
 * verified asset. No new job, artifact, SSE or asset protocol lives here.
 */

import type { Kysely, } from "kysely";
import type { AssetLinkInput, } from "../assets/service/types";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { HonkboxArtifactDeliveryUnavailableError, } from "../integrations/honkbox/artifacts";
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
  HonkboxCapabilityUnavailableError,
  openHonkboxEventStream,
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

/** Options for one honkbox image dispatch. */
export interface DispatchHonkboxImageOptions extends HonkboxImageTarget {
  readonly prompt: string;
  readonly negativePrompt?: string;
  readonly outputFormat: string;
  readonly size?: string;
  readonly width?: number;
  readonly height?: number;
  readonly database: Kysely<DB>;
  readonly uploadDir: string;
  readonly ownerId: string;
  readonly links: readonly AssetLinkInput[];
  /** True when the calling route already holds a loop-lore scheduler slot.
   * Defaults to true: the production image route acquires one before dispatch. */
  readonly localAdmission?: boolean;
  /** Snapshot override for dropped-frame reconciliation. */
  readonly listJobs?: () => Promise<unknown>;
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

  const config = honkboxCustomProviderConfig({ ...opts.endpoint, model: "default", },);
  const dispatchOpts = { config, probe: opts.probe, localAdmission: opts.localAdmission ?? true, };
  // ponytail: one artifact per dispatch; add multi-artifact ingest when the
  // route carries an explicit artifact-selection contract.
  const submitted = await runHonkboxImageJob(dispatchOpts, {
    prompt: opts.prompt,
    n: 1,
    ...(opts.size ? { size: opts.size, } : {}),
    ...(opts.width === undefined ? {} : { width: opts.width, }),
    ...(opts.height === undefined ? {} : { height: opts.height, }),
    outputFormat: opts.outputFormat,
    ...(opts.negativePrompt ? { negativePrompt: opts.negativePrompt, } : {}),
  }, { artifactDelivery: true, },);

  const jobId = submitted.job_id ?? submitted.artifacts[0]?.job_id;
  if (!jobId) {
    throw new HonkboxArtifactDeliveryUnavailableError(
      "honkbox artifact-delivery response carried no job id",
    );
  }

  const events = await openHonkboxEventStream(dispatchOpts,);
  return await ingestHonkboxJobResult({
    baseUrl: opts.endpoint.baseUrl,
    ...(opts.endpoint.apiKey ? { apiKey: opts.endpoint.apiKey, } : {}),
    probe: opts.probe,
    events,
    jobId,
    ...(submitted.artifacts[0] ? { artifactId: submitted.artifacts[0].artifact_id, } : {}),
    database: opts.database,
    uploadDir: opts.uploadDir,
    ownerId: opts.ownerId,
    links: opts.links,
    ...(opts.listJobs ? { listJobs: opts.listJobs, } : {}),
  },);
}
