// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * One honkbox Blender job dispatch: submit the typed asset job, wait the live
 * job feed for its model frame, then persist the GLB through the landed
 * blender-glb seam and attach the caller's entity links. No new job,
 * artifact, SSE or asset protocol lives here.
 */

import type { Kysely, } from "kysely";
import { linkAsset, } from "../assets/service/links";
import type { AssetLinkInput, } from "../assets/service/types";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import {
  type BlenderJobRequest,
  submitHonkboxBlenderJob,
} from "../integrations/honkbox/blender";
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
} from "../integrations/honkbox/provider";
import { honkboxCustomProviderConfig, } from "../integrations/honkbox/provider-config";
import {
  type HonkboxJobEvent,
  parseHonkboxJobEvent,
} from "../integrations/honkbox/result-ingest";
import { jsonParseOr, } from "../utils";
import {
  type PersistBlenderGlbResult,
  persistHonkboxBlenderGlb,
} from "./blender-glb-persistence";

const REQUIRED_FEATURES = ["jobs", "blender", "artifactDelivery", "events",] as const;

/**
 * Overall deadline for the SSE event-collection loop. safeFetch exempts
 * streaming bodies from its timeout, so a stalled honkbox event stream must
 * be cut here or the request never settles.
 */
const COLLECT_DEADLINE_MS = 10 * 60 * 1000;

/** Capability-ready honkbox endpoint, or undefined when not configured. */
export interface HonkboxBlenderTarget {
  readonly endpoint: HonkboxEndpoint;
  readonly probe: HonkboxProbeResult;
}

/** Options for one honkbox Blender dispatch. */
export interface DispatchHonkboxBlenderJobOptions extends HonkboxBlenderTarget {
  readonly request: BlenderJobRequest;
  readonly database: Kysely<DB>;
  readonly uploadDir: string;
  readonly ownerId: string;
  readonly links: readonly AssetLinkInput[];
  /** True when the calling route already holds a loop-lore scheduler slot.
   * Defaults to true: the Blender route acquires one before dispatch. */
  readonly localAdmission?: boolean;
  /** Replay key for the Blender submit, 1..=128 characters when supplied. */
  readonly idempotencyKey?: string;
  /** Overall deadline for the SSE event-collection loop. Defaults to {@link COLLECT_DEADLINE_MS}. */
  readonly collectDeadlineMs?: number;
}

/** Persisted GLB, or a named terminal job outcome; errors throw. */
export type DispatchHonkboxBlenderJobOutcome =
  | PersistBlenderGlbResult
  | { ok: false; reason: "cancelled" | "failed"; detail: string };

/** @param opts - server config and database
 * @returns a probed honkbox target when all Blender flags are on
 */
export async function honkboxBlenderTarget(opts: {
  readonly config: Config;
  readonly database: Kysely<DB>;
},): Promise<HonkboxBlenderTarget | undefined> {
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

/** One SSE envelope split into its label and concatenated data lines. */
interface BlenderSseEnvelope {
  readonly event: string;
  readonly data: string;
}

/** @param frame - raw SSE frame text
 * @returns the event label and concatenated data lines
 */
function parseBlenderSseEnvelope(frame: string,): BlenderSseEnvelope {
  const lines = frame.split("\n",).map((line,) => line.trimEnd());
  const event = lines.find((line,) => line.startsWith("event:",))?.slice(6,).trim() ?? "";
  const data = lines
    .filter((line,) => line.startsWith("data:",))
    .map((line,) => line.slice(5,).trimStart())
    .join("\n",);

  return { event, data, };
}

/** Collect one Blender job's model frames, mirroring the image ingest's
 * terminal semantics without its snapshot recovery.
 * @param events - live response returned by `openHonkboxEventStream`
 * @param jobId - registry id of the submitted Blender job
 * @returns the collected result frames, or the terminal job outcome
 */
async function collectBlenderFrames(
  events: Response,
  jobId: string,
  deadlineMs: number = COLLECT_DEADLINE_MS,
): Promise<
  | { readonly ok: true; readonly frames: HonkboxJobEvent[] }
  | { readonly ok: false; readonly reason: "cancelled" | "failed"; readonly detail: string }
> {
  const frames: HonkboxJobEvent[] = [];
  if (!events.body) { return { ok: true, frames, }; }

  const reader = events.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + deadlineMs;
  try {
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return {
          ok: false,
          reason: "failed",
          detail: `job ${jobId} event stream exceeded the ${deadlineMs}ms collection deadline`,
        };
      }

      let timer: ReturnType<typeof setTimeout> | undefined;
      let chunk: Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>;
      try {
        chunk = await Promise.race([
          reader.read(),
          new Promise<never>((_resolve, reject,) => {
            timer = setTimeout(() => {
              reject(new Error("collect deadline",),);
            }, remaining,);
          },),
        ],);
      } catch {
        return {
          ok: false,
          reason: "failed",
          detail: `job ${jobId} event stream exceeded the ${deadlineMs}ms collection deadline`,
        };
      } finally {
        clearTimeout(timer,);
      }

      const { done, value, } = chunk;
      if (done) { break; }
      buf += decoder.decode(value, { stream: true, },);
      let idx: number;
      while ((idx = buf.indexOf("\n\n",)) >= 0) {
        const envelope = parseBlenderSseEnvelope(buf.slice(0, idx,),);
        buf = buf.slice(idx + 2,);

        const payload: unknown = envelope.data ? jsonParseOr<unknown>(envelope.data, undefined,) : undefined;
        const event = parseHonkboxJobEvent(payload, envelope.event,);
        if (!event) { continue; }
        if (event.id && event.id !== jobId) { continue; }

        if (event.event === "job_cancelled" || (event.cancelled && event.event === "job_finished")) {
          return { ok: false, reason: "cancelled", detail: `job ${jobId} was cancelled`, };
        }

        if (
          event.event === "job_finished" &&
          (event.status === "failed" || event.status === "error")
        ) {
          return { ok: false, reason: "failed", detail: `job ${jobId} failed`, };
        }

        if (event.event === "job_result" && event.artifactId) { frames.push(event,); }
        if (event.event === "job_finished") { return { ok: true, frames, }; }
      }
    }
  } finally {
    // Every early return (terminal events, deadline) must close the socket.
    try {
      await reader.cancel();
    } catch { /* stream already closed */ }
  }

  return { ok: true, frames, };
}

/** Options for collecting one already-submitted honkbox Blender job. */
export interface CollectHonkboxBlenderJobOptions extends HonkboxBlenderTarget {
  readonly jobId: string;
  readonly database: Kysely<DB>;
  readonly uploadDir: string;
  readonly ownerId: string;
  readonly links: readonly AssetLinkInput[];
  /** True when the calling route already holds a loop-lore scheduler slot. */
  readonly localAdmission?: boolean;
  /** Overall deadline for the SSE event-collection loop. Defaults to {@link COLLECT_DEADLINE_MS}. */
  readonly deadlineMs?: number;
}

/** Wait one submitted Blender job's feed, persist its GLB and attach the links.
 * @param opts - endpoint, job id, asset-store and link settings
 * @returns the landed persist outcome (cancelled/failed/no-model never create an asset)
 * @throws {HonkboxCapabilityUnavailableError} when the live contract cannot serve the job
 * @throws {HonkboxArtifactValidationError|Error} on transport/integrity failure
 */
export async function collectHonkboxBlenderJob(
  opts: CollectHonkboxBlenderJobOptions,
): Promise<DispatchHonkboxBlenderJobOutcome> {
  const config = honkboxCustomProviderConfig({ ...opts.endpoint, model: "default", },);
  const dispatchOpts = { config, probe: opts.probe, localAdmission: opts.localAdmission ?? true, };
  const events = await openHonkboxEventStream(dispatchOpts,);
  // ponytail: no /jobs snapshot recovery here, unlike the image ingest - a
  // dropped frame surfaces as no-model-artifact; add the reconcile pass when
  // the route needs the same gap cover.
  const collected = await collectBlenderFrames(
    events,
    opts.jobId,
    opts.deadlineMs ?? COLLECT_DEADLINE_MS,
  );

  if (!collected.ok) { return collected; }

  const persisted = await persistHonkboxBlenderGlb({
    database: opts.database,
    uploadDir: opts.uploadDir,
    ownerId: opts.ownerId,
    ingest: {
      baseUrl: opts.endpoint.baseUrl,
      ...(opts.endpoint.apiKey ? { apiKey: opts.endpoint.apiKey, } : {}),
      probe: opts.probe,
      jobId: opts.jobId,
      frames: collected.frames,
    },
  },);

  if (!persisted.ok) { return persisted; }

  for (const link of opts.links) {
    await linkAsset({ database: opts.database, assetId: persisted.asset.id, link, },);
  }

  return persisted;
}

/** Submit one Blender job and persist its GLB as a model asset with links.
 * @param opts - endpoint, typed Blender request, asset-store and link settings
 * @returns the landed persist outcome (cancelled/failed/no-model never create an asset)
 * @throws {HonkboxCapabilityUnavailableError} when the live contract cannot serve the job
 * @throws {HonkboxBlenderUnavailableError} on submit refusal and transport/integrity failure
 */
export async function dispatchHonkboxBlenderJob(
  opts: DispatchHonkboxBlenderJobOptions,
): Promise<DispatchHonkboxBlenderJobOutcome> {
  for (const key of REQUIRED_FEATURES) {
    if (!isHonkboxFeatureEnabled(opts.probe, key,)) {
      throw new HonkboxCapabilityUnavailableError(`honkbox capability "${key}" is not available`,);
    }
  }

  const config = honkboxCustomProviderConfig({ ...opts.endpoint, model: "default", },);
  const dispatchOpts = { config, probe: opts.probe, localAdmission: opts.localAdmission ?? true, };
  // ponytail: one artifact per dispatch; add multi-artifact ingest when the
  // route carries an explicit artifact-selection contract.
  const submitted = await submitHonkboxBlenderJob(
    dispatchOpts,
    opts.request,
    opts.idempotencyKey === undefined ? {} : { idempotencyKey: opts.idempotencyKey, },
  );

  return collectHonkboxBlenderJob({
    endpoint: opts.endpoint,
    probe: opts.probe,
    jobId: submitted.job_id,
    database: opts.database,
    uploadDir: opts.uploadDir,
    ownerId: opts.ownerId,
    links: opts.links,
    ...(opts.localAdmission === undefined ? {} : { localAdmission: opts.localAdmission, }),
    ...(opts.collectDeadlineMs === undefined ? {} : { deadlineMs: opts.collectDeadlineMs, }),
  },);
}
