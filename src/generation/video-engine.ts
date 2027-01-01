// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Video generation engine — ComfyUI workflow dispatch with cross-instance
 * failover and per-instance BYO key resolution (epic-video-generation Phase
 * A: the workflow-based provider; BYOK cloud tiers stay separate).
 *
 * Workflows are template-driven from config: each `generation.providers.video`
 * entry names a workflow file under `configs/workflows/` the OPERATOR authored
 * (no video workflow ships with the repo — node packs differ per server).
 * The engine substitutes the request's prompt/seed/etc. into the graph,
 * submits it, polls to completion, and downloads the video sink.
 */

import { randomUUID, } from "node:crypto";
import { mimeFromExtension, } from "../assets/service/detect";
import type { VideoProviderConfig, } from "../config/schema";
import { getChildLogger, } from "../logger";
import { ComfyUIClient, } from "./providers/comfyui";
import type { ComfyUIModelOverrides, } from "./providers/comfyui-model-discovery";
import { pickVideoSink, } from "./providers/comfyui-poll";
import type { ComfyUIProgressEvent, } from "./providers/comfyui-progress";
import { orderByMediaHistory, recordMediaOutcome, } from "./routing/media-history";
import { loadComfyUIWorkflow, } from "./workflow-loader";

/** Resolver for a provider's BYO API key, keyed by provider NAME — a key
 * stored for instance A is never handed to instance B during failover. */
export type VideoApiKeyResolver = (providerName: string,) => Promise<string | undefined>;

/** Workflow loader seam — injectable so tests skip module-level mocking. */
export type VideoWorkflowLoader = typeof loadComfyUIWorkflow;

/** Discriminated outcome: one video clip, or the failure to report. */
export type VideoGenOutcome =
  | { ok: true; buffer: Buffer; mimeType: string; providerId: string }
  | { ok: false; error: string; status: number };

/** Generation request inputs (workflow variables beyond the standard set). */
export interface VideoGenRequest {
  prompt: string;
  negativePrompt?: string;
  seed?: number;
  /** Clip length in seconds — substituted as `seconds` for time-based graphs. */
  seconds?: number;
  /** Frame count override — substituted as `frames` for frame-count graphs. */
  frames?: number;
  width?: number;
  height?: number;

  /** ComfyUI sampling controls; fall back to workflow defaults when absent. */
  steps?: number;
  cfgScale?: number;
  sampler?: string;
  scheduler?: string;
  /** Picked model roles; fall back to persisted pins then config pins. */
  model?: string;
  diffusion?: string;
  clip?: string;
  vae?: string;
  clipVision?: string;
  /** Persisted pins keyed by provider name; request fields win. */
  modelPins?: Record<string, ComfyUIModelOverrides>;
}

const log = getChildLogger("video-comfyui",);

function failure(error: string, status: number,): VideoGenOutcome {
  return { ok: false, error, status, };
}

/**
 * Generate one video clip with the configured providers (ordered failover).
 *
 * The first backend returning a video sink wins; each attempt resolves its
 * own BYO key by provider name, and a stored key that FAILS to decrypt
 * aborts the whole request (fail-closed — the operator's instance credential
 * is never silently billed). Timeout maps to 504, execution failure to 502,
 * a video-less output to 503, and an unloadable workflow to 500.
 * @param providers - configured video providers (may be undefined)
 * @param request - generation request inputs
 * @param resolveApiKey - optional BYO key resolver keyed by provider name
 * @param loadWorkflow - workflow loader seam (tests inject a stub)
 * @returns the clip outcome; the LAST candidate's failure when all fail
 */
/** Options threaded into the failover loop for cancellation wiring. */
export interface VideoFailoverOptions {
  /** Job id, used to register/clear the in-flight remote prompt. */
  jobId?: string;
  /** Polled between candidates so a cancelled job stops resubmitting. */
  isCancelled?: () => boolean;
  /** Aborts the remote wait and its sleep when the generation is cancelled. */
  signal?: AbortSignal;
  /** Optional ComfyUI progress sink; when set, the client subscribes to the
   * progress socket (per-call clientId) for the remote wait. */
  onProgress?: (event: ComfyUIProgressEvent,) => void;
}

/** Remote prompt still executing per job id, for best-effort interruption. */
const activeRemotePrompts = new Map<string, { client: ComfyUIClient; promptId: string }>();

/**
 * Best-effort interrupt of a job's still-running remote ComfyUI prompt
 * (`POST /interrupt`). Logged, never throws — the remote box frees itself
 * at its own deadline even when the call fails.
 * @param jobId - the job whose in-flight prompt to interrupt
 */
export async function cancelActiveVideoPrompt(jobId: string,): Promise<void> {
  const active = activeRemotePrompts.get(jobId,);
  if (!active) { return; }

  activeRemotePrompts.delete(jobId,);
  try {
    await active.client.cancelExecution(active.promptId,);
    log?.info("interrupted remote ComfyUI prompt on cancel", { promptId: active.promptId, },);
  } catch (error) {
    log?.warn("failed to interrupt remote ComfyUI prompt", {
      promptId: active.promptId,
      error: error instanceof Error ? error.message : String(error,),
    },);
  }
}

export async function generateVideoWithFailover(
  providers: VideoProviderConfig[] | undefined,
  request: VideoGenRequest,
  resolveApiKey?: VideoApiKeyResolver,
  loadWorkflow: VideoWorkflowLoader = loadComfyUIWorkflow,
  options: VideoFailoverOptions = {},
): Promise<VideoGenOutcome> {
  // Performed-history ordering (Slice 11): failure-dominated providers
  // from recent attempts deprioritize; nothing is excluded
  // (all-unhealthy keeps this order).
  const candidates = orderByMediaHistory(
    providers ?? [],
    "video",
    (candidate,) => ({ provider: candidate.name, model: request.model ?? candidate.models?.checkpoint, }),
  );

  if (candidates.length === 0) {
    return failure(
      "No video generation provider configured. Set config.generation.providers.video in your config file.",
      501,
    );
  }

  let last: VideoGenOutcome | undefined;
  for (const candidate of candidates) {
    if (options.isCancelled?.()) { return failure("Generation cancelled", 409,); }

    const apiKey = await resolveApiKey?.(candidate.name,);
    const outcome = await runCandidate(
      candidate,
      request,
      apiKey,
      loadWorkflow,
      options.jobId,
      options.isCancelled,
      options.signal,
      options.onProgress,
    );

    if (outcome.ok) {
      recordMediaOutcome({
        kind: "video",
        provider: candidate.name,
        model: request.model ?? candidate.models?.checkpoint,
        ok: true,
      },);

      return outcome;
    }

    // A cancellation is not a provider failure — never recorded.
    if (outcome.status !== 409) {
      recordMediaOutcome({
        kind: "video",
        provider: candidate.name,
        model: request.model ?? candidate.models?.checkpoint,
        ok: false,
      },);
    }

    last = outcome;
    if (options.isCancelled?.()) {
      await cancelActiveVideoPrompt(options.jobId ?? "",);
      return failure("Generation cancelled", 409,);
    }
  }

  return last!;
}

/**
 * Interrupt a submitted prompt on Stop, preferring the registered job handle
 * (which owns the active-prompt map entry and its log).
 */
async function interruptOnCancel(
  candidate: VideoProviderConfig,
  client: ComfyUIClient,
  jobId: string | undefined,
  submittedPromptId: string | undefined,
): Promise<void> {
  if (jobId !== undefined) {
    await cancelActiveVideoPrompt(jobId,);
    return;
  }

  if (submittedPromptId === undefined) { return; }
  try {
    await client.cancelExecution(submittedPromptId,);
  } catch (cancelError) {
    log?.warn("failed to interrupt remote ComfyUI prompt", {
      workflow: candidate.workflow,
      error: cancelError instanceof Error ? cancelError.message : String(cancelError,),
      promptId: submittedPromptId,
    },);
  }
}

/**
 * Run one provider candidate end-to-end.
 * @param candidate - the configured video provider
 * @param request - generation request inputs
 * @param apiKey - resolved credential (BYO or operator); undefined = anonymous
 * @param loadWorkflow - workflow loader seam (tests inject a stub)
 * @param jobId - job id used to register/clear the in-flight remote prompt
 * @param isCancelled - polled during the remote wait so Stop interrupts the
 * prompt and keeps its map entry alive for `cancelActiveVideoPrompt`
 * @param signal - abort signal for the same wait (wakes its sleep early)
 * @returns the clip outcome for this candidate
 */
async function runCandidate(
  candidate: VideoProviderConfig,
  request: VideoGenRequest,
  apiKey: string | undefined,
  loadWorkflow: VideoWorkflowLoader,
  jobId?: string,
  isCancelled?: () => boolean,
  signal?: AbortSignal,
  onProgress?: (event: ComfyUIProgressEvent,) => void,
): Promise<VideoGenOutcome> {
  const client = new ComfyUIClient({
    baseUrl: candidate.baseUrl,
    timeout: candidate.generationTimeout,
    apiKey,
    // Progress socket only when a sink wants it: waitForFiles subscribes
    // per prompt when clientId is present; no sink = unchanged behavior.
    ...(onProgress ? { clientId: randomUUID(), onProgress, } : {}),
  },);

  const pins = request.modelPins?.[candidate.name];
  const models = candidate.models;

  let workflow;
  try {
    workflow = await loadWorkflow(candidate.workflow, {
      prompt: request.prompt,
      negativePrompt: request.negativePrompt,
      seed: request.seed,
      seconds: request.seconds,
      frames: request.frames,
      width: request.width,
      height: request.height,

      steps: request.steps,
      cfgScale: request.cfgScale,
      sampler: request.sampler,
      scheduler: request.scheduler,
      model: request.model ?? pins?.checkpoint ?? models?.checkpoint,
      diffusion: request.diffusion ?? pins?.diffusion ?? models?.diffusion,
      clip: request.clip ?? pins?.clip ?? models?.clip,
      vae: request.vae ?? pins?.vae ?? models?.vae,
      clip_vision: request.clipVision ?? pins?.clip_vision ?? models?.clip_vision,
    },);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error,);
    log?.error("video workflow load failed", error instanceof Error ? error : undefined, {
      workflow: candidate.workflow,
    },);

    return failure(`Video workflow "${candidate.workflow}" could not be loaded: ${message}`, 500,);
  }

  let submittedPromptId: string | undefined;
  try {
    // Submit → poll → download the video sink. waitForFiles (not
    // runWorkflowFiles) so the file REF survives — the sink's filename
    // determines the mime type (mp4/webm/mkv differ per node pack).
    const { prompt_id, } = await client.submitWorkflow(workflow,);
    submittedPromptId = prompt_id;
    if (jobId !== undefined) {
      activeRemotePrompts.set(jobId, { client, promptId: prompt_id, },);
    }

    const refs = await client.waitForFiles(prompt_id, undefined, { signal, isCancelled, },);
    // A cancel that landed while the render was in flight but after the wait
    // completed normally: the map entry STAYS so the failover loop / settle
    // path's cancelActiveVideoPrompt (which owns the logged interrupt) still
    // finds it. A cancel observed INSIDE the wait throws instead; the catch
    // below interrupts immediately and clears the entry.
    if (isCancelled?.()) {
      return failure("Generation cancelled", 409,);
    }

    const clip = pickVideoSink(refs,);
    if (!clip) {
      if (jobId !== undefined) { activeRemotePrompts.delete(jobId,); }
      return failure("ComfyUI workflow produced no video output", 503,);
    }

    const buffer = await client.downloadFile(clip.file,);

    if (jobId !== undefined) { activeRemotePrompts.delete(jobId,); }
    return {
      ok: true,
      buffer,
      mimeType: mimeFromExtension(clip.file.filename,),
      providerId: `comfyui:${candidate.workflow}`,
    };
  } catch (error) {
    if (signal?.aborted || isCancelled?.()) {
      await interruptOnCancel(candidate, client, jobId, submittedPromptId,);
      return failure("Generation cancelled", 409,);
    }

    const message = error instanceof Error ? error.message : String(error,);
    const timedOut = message.includes("timed out",);
    log?.error("video generation failed", error instanceof Error ? error : undefined, {
      workflow: candidate.workflow,
      timedOut,
    },);

    // A timed-out (or otherwise failed) candidate's remote prompt keeps
    // occupying the box — interrupt it best-effort so the next admitted
    // render does not share the GPU with a zombie. Only interrupt when the
    // workflow was actually submitted: a submit failure (bad graph, auth,
    // network) must never cancel an unrelated render on the same box.
    if (submittedPromptId !== undefined) {
      try {
        await client.cancelExecution(submittedPromptId,);
        log?.info("interrupted remote ComfyUI prompt after failure", {
          workflow: candidate.workflow,
          timedOut,
          promptId: submittedPromptId,
        },);
      } catch (cancelError) {
        log?.warn("failed to interrupt remote ComfyUI prompt", {
          workflow: candidate.workflow,
          error: cancelError instanceof Error ? cancelError.message : String(cancelError,),
          promptId: submittedPromptId,
        },);
      }
    }

    if (jobId !== undefined) { activeRemotePrompts.delete(jobId,); }
    return failure(
      timedOut
        ? `Video generation timed out after ${candidate.generationTimeout}ms`
        : `Video generation failed: ${message}`,
      timedOut ? 504 : 502,
    );
  }
}
