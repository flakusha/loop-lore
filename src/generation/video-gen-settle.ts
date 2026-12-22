// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 270
// Cohesive settle continuation: dispatch-gate admission, failover, persistence and terminal marks are one sequence.

/**
 * Video render settle continuation: dispatch-gate admission, engine failover,
 * persistence, and terminal job marks. Split from video-gen-route.ts to keep
 * the size gate green; behavior unchanged.
 */
import type { Kysely, } from "kysely";
import { persistGeneratedImages, } from "../assets/service";
import { deleteAsset, } from "../assets/service/delete";
import { extensionForMime, } from "../assets/service/detect";
import { loadConfig, } from "../config/load";
import type { VideoProviderConfig, } from "../config/schema";
import { getDatabase, } from "../db/index";
import type { DB, } from "../db/schema";
import {
  getHonkboxCapabilities,
  type HonkboxQueueDecision,
  honkboxQueueDecision,
  isHonkboxFeatureEnabled,
} from "../integrations/honkbox/capabilities";
import {
  type HonkboxEndpoint,
  resolveHonkboxEndpoint,
} from "../integrations/honkbox/endpoint";
import { readEffectiveLlamaSwapConfig, } from "../llm/llama-swap-effective-config";
import { releaseModelsForRender, } from "../llm/llama-swap-release";
import { getChildLogger, } from "../logger";
import {
  type DiscardOnCancelHandle,
  isActiveAttemptAborted,
  NEVER_DISCARDED,
  registerDiscardOnCancel,
} from "./cancellation-actions/side-effects";
import { isGenerationHeld, } from "./global-hold";
import { composeVideoBackends, } from "./video-backend-instances";
import {
  dispatchThroughVideoGate,
  setVideoPreDispatchHook,
  VIDEO_QUEUE_WAIT_MS,
  VideoQueueWaitError,
} from "./video-dispatch-gate";
import {
  cancelActiveVideoPrompt,
  generateVideoWithFailover,
  type VideoApiKeyResolver,
  type VideoGenRequest,
} from "./video-engine";
import { journalVideoJob, } from "./video-job-record";
import {
  cancelVideoJob,
  completeVideoJob,
  failVideoJob,
  getVideoJob,
  type VideoJob,
} from "./video-jobs";

/**
 * Honkbox endpoint for video settle: config-file first (stored provider
 * second) via the shared resolver, env as fallback. Resolver failures
 * (e.g. no database in a test process) degrade to the env read.
 * @param opts - injectable config + database; omitted reads the globals
 * @returns the resolved endpoint, or undefined when none is configured
 */
export async function honkboxEndpointForVideo(
  opts?: Parameters<typeof resolveHonkboxEndpoint>[0],
): Promise<HonkboxEndpoint | undefined> {
  try {
    const resolved = await resolveHonkboxEndpoint(
      opts ?? { config: loadConfig(), database: getDatabase(), },
    );

    if (resolved) { return resolved; }
  } catch {
    // fall through to the env read below
  }

  const baseUrl = process.env.HONKBOX_BASE_URL;
  if (!baseUrl) { return undefined; }
  return { baseUrl, apiKey: process.env.HONKBOX_API_KEY, };
}

/**
 * Read the probed honkbox queue verdict for a local render. The probe is the
 * shared cached capabilities read — no second transport, no per-render probe
 * storm. Unreachable or unconfigured honkbox leaves local admission unchanged.
 */
async function honkboxVideoQueueDecision(): Promise<HonkboxQueueDecision | undefined> {
  const endpoint = await honkboxEndpointForVideo();
  if (!endpoint) { return undefined; }

  const probe = await getHonkboxCapabilities(endpoint,);

  return probe.ok && probe.supported ? honkboxQueueDecision(probe.capabilities,) : undefined;
}

/**
 * Kick a stored video job through the existing dispatch gate.
 */
export function startVideoRender(job: VideoJob, deps: {
  generationTimeout: number;
  resolveApiKey: VideoApiKeyResolver;
  database: Kysely<DB>;
  uploadDir: string;
  discard: DiscardOnCancelHandle;
  queueDecision?: HonkboxQueueDecision;
},): void {
  if (job.started) { return; }
  const current = getVideoJob(job.id,);
  if (!current || current.status !== "pending") { return; }

  // Resumed renders (deferred, re-parked or boot-restored) outlive the
  // attempt that registered the submit-time handle, so bind the current
  // active chat attempt's handle on re-entry. The initial live start keeps
  // its existing handle unchanged.
  let resume = current.deferred === true;
  const run = (): void => {
    const refreshed = resume ? registerDiscardOnCancel(job.chatId, "other", job.id,) : NEVER_DISCARDED;
    const discard: DiscardOnCancelHandle = refreshed === NEVER_DISCARDED
      ? deps.discard
      : {
        isDiscarded: () => deps.discard.isDiscarded() || refreshed.isDiscarded(),
        signal: AbortSignal.any([deps.discard.signal, refreshed.signal,],),
      };

    resume = true;
    runVideoRender({
      jobId: job.id,
      prompt: job.request.prompt,
      providers: job.providers,
      generationTimeout: deps.generationTimeout,
      request: job.request,
      resolveApiKey: deps.resolveApiKey,
      database: deps.database,
      uploadDir: deps.uploadDir,
      ownerId: job.ownerId,
      chatId: job.chatId,
      messageId: job.messageId,
      discard,
      queueDecision: deps.queueDecision,
    },).catch((error: unknown,) => {
      getChildLogger("video-gen",)?.error(
        "video render continuation threw",
        error instanceof Error ? error : new Error(String(error,),),
        { jobId: job.id, },
      );

      failVideoJob(job.id, error instanceof Error ? error.message : String(error,), 500,);
    },);
  };

  current.resume = run;
  if (current.deferred) { return; }
  job.started = true;
  run();
}

/**
 * Cancellation arrives either through the chat side-effect handle or through
 * the job-control endpoint; both must trip the same persistence guards.
 */
function isDiscarded(jobId: string, handle: DiscardOnCancelHandle, chatId?: string,): boolean {
  const job = getVideoJob(jobId,);
  // A missing job was evicted at the store cap; its render has no poll
  // target, so treat the late result as discarded (no orphan asset write).
  // A deferred/restored job also stays bound to its chat attempt abort
  // state in case the resume-time handle went stale.
  return handle.isDiscarded() || job === undefined || job.discarded === true || isActiveAttemptAborted(chatId,);
}

/**
 * Settle one submitted video job: per-box gate admission, engine failover,
 * then the persistence block, then mark the job done or failed.
 */
async function runVideoRender(job: {
  jobId: string;
  prompt: string;
  providers: VideoProviderConfig[];
  generationTimeout: number;
  request: VideoGenRequest;
  resolveApiKey: VideoApiKeyResolver;
  database: Kysely<DB>;
  uploadDir: string;
  ownerId: string;
  chatId?: string;
  messageId?: string;
  discard: DiscardOnCancelHandle;
  queueDecision?: HonkboxQueueDecision;
},): Promise<void> {
  // Defense-in-depth: never dispatch new work while globally paused.
  // Route/recovery gates should prevent this; re-park so lazy pump resumes later.
  // isGenerationHeld fails closed, so an unreadable hold re-parks here too.
  if (await isGenerationHeld(job.database,)) {
    const current = getVideoJob(job.jobId,);
    if (current && current.status === "pending") {
      const scheduledFor = Date.now() + 15_000;
      current.started = false;
      current.deferred = true;
      current.scheduledFor = scheduledFor;
      current.deadline += Math.max(0, scheduledFor - Date.now(),);
      journalVideoJob(current,);
    }

    return;
  }

  const log = getChildLogger("video-gen",);
  let outcome: Awaited<ReturnType<typeof generateVideoWithFailover>> | undefined;
  try {
    await dispatchThroughVideoGate({
      providers: job.providers,
      queueDecision: job.queueDecision ?? await honkboxVideoQueueDecision(),
      queueWaitMs: VIDEO_QUEUE_WAIT_MS,
      // Per docs/spec/integrations/video-generation.md the render budget
      // starts at gate admission — queue-wait is NOT part of
      // generationTimeoutMs — so re-stamp the deadline when admitted.
      onAdmitted: () => {
        const admitted = getVideoJob(job.jobId,);
        if (admitted) { admitted.deadline = Date.now() + job.generationTimeout; }
      },
      run: () =>
        generateVideoWithFailover(job.providers, job.request, job.resolveApiKey, undefined, {
          jobId: job.jobId,
          isCancelled: () => isDiscarded(job.jobId, job.discard, job.chatId,),
          signal: job.discard.signal,
        },).then(
          (settled,) => {
            outcome = settled;
          },
        ),
    },);
  } catch (error) {
    if (error instanceof VideoQueueWaitError) {
      log?.warn("video render refused at queue admission", { jobId: job.jobId, reason: error.reason, },);

      failVideoJob(job.jobId, error.message, error.status,);
      return;
    }

    const status = (error as { status?: number }).status ?? 500;
    const message = error instanceof Error ? error.message : String(error,);
    log?.warn("video render dispatch failed", { jobId: job.jobId, },);
    failVideoJob(job.jobId, message, status,);
    return;
  }

  if (!outcome) {
    failVideoJob(job.jobId, "video render settled without an outcome", 500,);
    return;
  }

  if (isDiscarded(job.jobId, job.discard, job.chatId,)) {
    await cancelActiveVideoPrompt(job.jobId,);
    cancelVideoJob(job.jobId, job.ownerId, "Generation cancelled",);
    return;
  }

  if (Date.now() > (getVideoJob(job.jobId,)?.deadline ?? Number.POSITIVE_INFINITY)) {
    log?.warn("video render resolved after its deadline", { jobId: job.jobId, },);
    failVideoJob(job.jobId, `Video generation timed out after ${job.generationTimeout}ms`, 504,);
    return;
  }

  if (!outcome.ok) {
    failVideoJob(job.jobId, outcome.error, outcome.status,);
    return;
  }

  const settled = outcome;

  const links = [
    ...(job.messageId ? [{ entityType: "message" as const, entityId: job.messageId, label: "generated", },] : []),
    ...(job.chatId ? [{ entityType: "chat" as const, entityId: job.chatId, label: "generated", },] : []),
  ];

  if (isDiscarded(job.jobId, job.discard, job.chatId,)) {
    cancelVideoJob(job.jobId, job.ownerId, "Generation cancelled",);
    return;
  }

  const persisted = await persistGeneratedImages({
    database: job.database,
    uploadDir: job.uploadDir,
    images: [settled.buffer,],
    mimeType: settled.mimeType,
    ownerId: job.ownerId,
    altText: `Generated video: ${job.prompt.slice(0, 80,)}`,
    links,
    assetType: "video",
    makeFilename: () => `${job.jobId}.${extensionForMime(settled.mimeType,)}`,
  },);

  const asset = persisted[0]?.asset;
  if (!asset) {
    log?.error("video asset persistence failed", undefined, { jobId: job.jobId, },);
    failVideoJob(job.jobId, "video asset persistence failed", 500,);
    return;
  }

  if (isDiscarded(job.jobId, job.discard, job.chatId,)) {
    try {
      await deleteAsset({ database: job.database, assetId: asset.id, uploadDir: job.uploadDir, },);
    } catch (error) {
      log?.warn("cancelled video asset cleanup failed", { jobId: job.jobId, error: String(error,), },);
    }

    cancelVideoJob(job.jobId, job.ownerId, "Generation cancelled",);
    return;
  }

  completeVideoJob(job.jobId, {
    id: asset.id,
    url: `/api/v1/assets/${asset.id}/raw`,
    filename: asset.filename,
    mimeType: asset.mime_type,
    provider: settled.providerId,
  },);
}

/**
 * B1 composition: the gate owns the box slot, the sibling unload owns the
 * release semantics. Register once at module load; the box key is
 * intentionally unused (the base resolves from app config — explicit base or
 * `generation.autoStart.llamaSwap.listenPort` from the spawned proxy — never
 * request input). A dead proxy is reported loud (`probeOk:false` + warn) but
 * never aborts the render (runVideoPreDispatchHook logs). With HONKBOX_* set
 * and residency_control advertised, honkbox owns the single GPU slot.
 */
setVideoPreDispatchHook(async () => {
  let listenPort: number | undefined;
  try {
    const effective = await readEffectiveLlamaSwapConfig(
      getDatabase(),
      loadConfig().generation.autoStart?.llamaSwap,
    );

    listenPort = effective?.listenPort;
  } catch {
    listenPort = undefined;
  }

  const instances = composeVideoBackends();
  const endpoint = await honkboxEndpointForVideo();
  if (!endpoint) {
    await releaseModelsForRender({ listenPort, ...(instances ? { instances, } : {}), },);
    return;
  }

  const honkboxBaseUrl = endpoint.baseUrl;
  const apiKey = endpoint.apiKey;
  const honkboxProbe = await getHonkboxCapabilities(endpoint,);
  if (!isHonkboxFeatureEnabled(honkboxProbe, "residency_control",)) {
    await releaseModelsForRender({ listenPort, ...(instances ? { instances, } : {}), },);
    return;
  }

  // honkbox owns the GPU slot, but the composition above still holds
  // shared-admission leases; drop them or the process-wide budget leaks.
  if (instances) {
    for (const target of instances.releasable()) { instances.release(target.id,); }
  }

  await releaseModelsForRender({
    honkbox: { baseUrl: honkboxBaseUrl, apiKey, probe: honkboxProbe, },
  },);
},);
