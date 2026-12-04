// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 482
/**
 * POST /api/v1/generation/video — generate one video clip via a configured
 * ComfyUI video workflow (epic-video-generation Phase A / TASK-video-gen-route).
 *
 * Auth contract mirrors image generation (BUG-generation-control-plane-routes-
 * lack-authorization): 401 without a user, chat linkage scoped by
 * `checkChatAccess` (IDOR write guard), BYO keys resolved per provider name
 * with fail-closed decrypt (epic-byok-api-keys.md).
 */
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { persistGeneratedImages, } from "../assets/service";
import { deleteAsset, } from "../assets/service/delete";
import { extensionForMime, } from "../assets/service/detect";
import { getStore, } from "../async/store-registry";
import { callAux, } from "../aux-pipeline/runner";
import { checkChatAccess, } from "../chat/service";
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
import { readEffectiveLlamaSwapConfig, } from "../llm/llama-swap-effective-config";
import { releaseModelsForRender, } from "../llm/llama-swap-release";
import { getChildLogger, } from "../logger";
import { resolveStoredComfyUIModelPins, } from "../routes/comfyui-models";
import { forbiddenResponse, } from "../routes/http-utils";

import { type DiscardOnCancelHandle, registerDiscardOnCancel, } from "./cancellation-actions/side-effects";
import { parseDeferTarget, } from "./job-control";
import { formatMinimaxPrompt, minimaxModeForWorkflow, } from "./minimax/prompt-format";
import { preflightRequest, } from "./preflight";
import { userApiKeyResolver, } from "./providers/user-api-key";
import { cancelledGenerationResponse, refuseIfStorageFull, } from "./route-guards";
import { getOwnedTemplate, } from "./template-service";
import { parseTemplatePayload, type SimpleTemplatePayload, } from "./template-types";
import { composeVideoBackends, } from "./video-backend-instances";
import {
  dispatchThroughVideoGate,
  setVideoPreDispatchHook,
  VIDEO_QUEUE_WAIT_MS,
  VideoQueueWaitError,
} from "./video-dispatch-gate";
import { generateVideoWithFailover, type VideoApiKeyResolver, type VideoGenRequest, } from "./video-engine";
import {
  cancelVideoJob,
  completeVideoJob,
  deferVideoJob,
  failVideoJob,
  getVideoJob,
  pumpDueVideoJobs,
  storeVideoJob,
  type VideoJob,
} from "./video-jobs";
import { getWorkflowDefaults, resolveWorkflowForUseCase, } from "./workflow-selection";

export { handleVideoGenerationStatus, } from "./video-gen-status";

/**
 * Flat per-clip byte estimate for the PRE-PROVIDER quota gate, taken before
 * the output size is known. A short 720p clip is roughly this big; refusing
 * here avoids paying for a render this instance cannot store.
 */
const ESTIMATED_VIDEO_BYTES = 50_000_000;
/** Max prompt length accepted per request. */
const MAX_PROMPT = 2_000;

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
  const honkboxBaseUrl = process.env.HONKBOX_BASE_URL;
  if (!honkboxBaseUrl) {
    await releaseModelsForRender({ listenPort, ...(instances ? { instances, } : {}), },);
    return;
  }

  const apiKey = process.env.HONKBOX_API_KEY;
  const honkboxProbe = await getHonkboxCapabilities({ baseUrl: honkboxBaseUrl, apiKey, },);
  if (!isHonkboxFeatureEnabled(honkboxProbe, "residency_control",)) {
    await releaseModelsForRender({ listenPort, ...(instances ? { instances, } : {}), },);
    return;
  }

  await releaseModelsForRender({
    honkbox: { baseUrl: honkboxBaseUrl, apiKey, probe: honkboxProbe, },
  },);
},);

/**
 * Read the probed honkbox queue verdict for a local render. The probe is the
 * shared cached capabilities read — no second transport, no per-render probe
 * storm. Unreachable or unconfigured honkbox leaves local admission unchanged.
 * @returns the queue verdict, or undefined when no live queue telemetry exists
 */
async function honkboxVideoQueueDecision(): Promise<HonkboxQueueDecision | undefined> {
  const baseUrl = process.env.HONKBOX_BASE_URL;
  if (!baseUrl) { return undefined; }

  const apiKey = process.env.HONKBOX_API_KEY;
  const probe = await getHonkboxCapabilities({
    baseUrl,
    ...(apiKey ? { apiKey, } : {}),
  },);

  return probe.ok && probe.supported ? honkboxQueueDecision(probe.capabilities,) : undefined;
}

/** Request body — prompt is required unless a template renders it. */
interface VideoGenBody {
  prompt?: string;
  negative_prompt?: string;
  seed?: number;
  seconds?: number;
  frames?: number;
  width?: number;
  height?: number;

  /** ComfyUI sampling controls; fall back to workflow defaults when absent. */
  steps?: number;
  cfgScale?: number;
  sampler_name?: string;
  scheduler?: string;
  /** Picked ComfyUI model roles (checkpoint alias `model`, plus diffusion). */
  model?: string;
  diffusion?: string;
  clip?: string;
  vae?: string;
  clip_vision?: string;
  /** User template whose rendered body becomes the prompt. */
  templateId?: string;
  /** {{variable}} values for the template body. */
  context?: Record<string, string>;
  /** Chat the clip belongs to; linkage requires access. */
  chatId?: string;
  /** Message the clip belongs to; linkage requires access. */
  messageId?: string;
  /** Explicit per-request workflow; overrides the stored/config selection. */
  workflow?: string;
  /** LoRA config; validated then refused — the video path cannot apply LoRA. */
  lora?: unknown;
  /** Plain per-cut scenario for MiniMax FL/REF prompt conversion. */
  details?: string;
  shots?: string[];
  references?: string[];
  /** Epoch ms to park the job until (wait-vs-delay submit-time control). */
  scheduledFor?: number;
}

/**
 * Render a video template body by substituting {{variables}} from ctx.
 * @param payload - parsed video/audio (simple) template payload
 * @param ctx - variable values; an unset variable renders as empty
 * @returns the rendered prompt (trimmed)
 */
function renderVideoPrompt(payload: SimpleTemplatePayload, ctx: Record<string, string>,): string {
  return payload.body
    .replace(/\{\{(\w+)\}\}/g, (_match, name: string,) => ctx[name] ?? "",)
    .trim();
}

/**
 * Generate one video clip and persist it as a video asset.
 * @param body - request body (unknown until validated here)
 * @param database - Kysely handle (defaults to the process DB)
 * @param userId - authenticated caller (required)
 * @param userRole - caller role for chat access checks
 * @returns the JSON response with the persisted asset
 */
export async function handleVideoGeneration(
  body: unknown,
  database?: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
): Promise<Response> {
  if (!userId) {
    return Response.json({ error: "Authentication required", status: 401, }, { status: 401, },);
  }

  const req = body as VideoGenBody;

  // Reject malformed structured input before any job is stored or a provider
  // is submitted. Failure follows this route's existing 4xx envelope.
  // req.workflow is a library name (string), not a graph: only a graph
  // object has structure worth validating; names resolve downstream.
  const preflight = preflightRequest({
    workflow: typeof req.workflow === "object" && req.workflow !== null ? req.workflow : undefined,
    lora: req.lora,
  },);

  if (!preflight.ok) {
    return Response.json({ error: preflight.error, status: 400, }, { status: 400, },);
  }

  // A dropped LoRA request must never return a LoRA-free clip as success.
  // Video workflows have no LoRA application seam; refuse before any job is
  // stored rather than silently ignoring the pick.
  if (req.lora !== undefined) {
    return Response.json({
      error:
        "LoRA was requested but the video generation path cannot apply it. Use image generation with a LoRA-capable ComfyUI workflow, or omit lora; no video job was submitted.",
      status: 400,
    }, { status: 400, },);
  }

  const db = database ?? getDatabase();

  let resolvedChatId = req.chatId;
  if (req.messageId) {
    const msg = await db.selectFrom("messages",).select("chat_id",).where("id", "=", req.messageId,).executeTakeFirst();
    if (!msg) { return Response.json({ error: "Message not found", status: 404, }, { status: 404, },); }
    if (resolvedChatId && msg.chat_id !== resolvedChatId) {
      return Response.json({ error: "Message does not belong to chat", status: 400, }, { status: 400, },);
    }

    resolvedChatId = resolvedChatId ?? msg.chat_id;
  }

  // Authorization: when linked to a chat, only admin, creator, or a
  // participant may generate media for it (IDOR write guard).
  if (resolvedChatId) {
    const access = await checkChatAccess(db, resolvedChatId, userId, userRole,);
    if (!access.ok) { return forbiddenResponse(); }
  }

  const discard = registerDiscardOnCancel(resolvedChatId, "other",);

  const config = loadConfig();
  const providers = config.generation.providers.video;

  // Workflow precedence: explicit body field > stored user selection > config
  // default. Config is process-global: copy every provider before overriding
  // its workflow so one user's selection cannot leak into another request.
  // An inline graph object bypasses selection like an explicit name, but it
  // carries no name downstream — only strings override providers and select
  // the MiniMax converter (its startsWith assumes a name).
  const workflowName = typeof req.workflow === "string" ? req.workflow : undefined;
  const workflow = workflowName ?? (req.workflow === undefined
    ? await resolveWorkflowForUseCase({
      database: db,
      userId,
      useCase: "video.generate",
      fallback: providers?.[0]?.workflow,
    },)
    : undefined);

  const minimaxMode = minimaxModeForWorkflow(workflow,);
  // MiniMax accepts a plain per-cut scenario in `details` without a display
  // prompt; other paths still require the prompt field.
  const hasMinimaxDetails = minimaxMode !== null && (
    (typeof req.details === "string" && req.details.trim().length > 0) ||
    (req.shots?.length ?? 0) > 0 ||
    (req.references?.length ?? 0) > 0
  );

  // FEAT-065: a user template renders the final prompt from {{variables}}
  // when provided; the raw `prompt` field is then optional.
  let prompt = req.prompt ?? "";
  if (req.templateId) {
    const row = await getOwnedTemplate(db, req.templateId, userId,);
    if (!row) {
      return Response.json({ error: "Template not found", status: 404, }, { status: 404, },);
    }

    const payload = parseTemplatePayload(row.payload, row.modality,);
    if (row.modality !== "video" || !payload) {
      return Response.json({ error: "Template is not a video template", status: 400, }, { status: 400, },);
    }

    prompt = renderVideoPrompt(payload as SimpleTemplatePayload, req.context ?? {},);
  }

  // Concatenation (not a template literal): the size gate scans with
  // ts.createScanner, which mis-lexes an interpolated template tail and
  // recounts following comment lines as code.
  if (!hasMinimaxDetails && (!prompt || prompt.trim().length === 0 || prompt.length > MAX_PROMPT)) {
    return Response.json(
      { error: "prompt must be 1.." + MAX_PROMPT + " characters", status: 400, },
      { status: 400, },
    );
  }

  if (workflowName !== undefined) {
    const allowed = new Set([
      ...getWorkflowDefaults()["video.generate"].supported,
      ...(providers ?? []).map((provider,) => provider.workflow).filter(
        (id,): id is string => typeof id === "string" && id.length > 0,
      ),
    ],);

    if (!allowed.has(workflowName,)) {
      return Response.json({ error: "unsupported workflow: " + workflowName, status: 400, }, { status: 400, },);
    }
  }

  if (!providers || providers.length === 0) {
    return Response.json(
      {
        error: "No video generation provider configured. Set config.generation.providers.video in your config file.",
        status: 501,
      },
      { status: 501, },
    );
  }

  // Pre-provider quota gate: refuse before paying for an unstorable render.
  const quotaRefusal = await refuseIfStorageFull({
    database: db,
    uploadDir: config.assets.uploadDir,
    estimatedBytes: ESTIMATED_VIDEO_BYTES,
    assetType: "video",
  },);

  if (quotaRefusal) { return quotaRefusal; }

  const requestProviders = workflow === undefined
    ? providers
    : providers.map((provider,) => ({ ...provider, workflow, }));

  // Persisted picks are per instance; resolving by name keeps failover
  // candidates from borrowing another provider's model selection.
  const modelPins = await resolveStoredComfyUIModelPins(
    db,
    userId,
    [...new Set(requestProviders.map((provider,) => provider.name),),],
  );

  // MiniMax H3 FL/REF exports need the Director heading/shot grammar: a plain
  // scenario would otherwise substitute into an unformatted prompt. Convert
  // through the shared AUX seam (one retry inside) and fail closed on failure.
  if (minimaxMode) {
    const converted = await formatMinimaxPrompt({
      mode: minimaxMode,
      details: req.details ?? prompt,
      shots: req.shots,
      references: req.references,
      durationSeconds: req.seconds,
    }, {
      call: callAux,
      config,
      db,
      userId,
    },);

    if (!converted.ok) {
      return Response.json({
        error: "minimax_prompt_format_unavailable",
        status: 422,
        reason: converted.reason,
        ...(converted.missing ? { missing: converted.missing, } : {}),
      }, { status: 422, },);
    }

    if (converted.prompt.length > MAX_PROMPT) {
      return Response.json(
        { error: "minimax_prompt_too_long", status: 422, },
        { status: 422, },
      );
    }

    prompt = converted.prompt;
  }

  // Async submit: the render runs as a floating promise so one HTTP
  // request is not held through a multi-minute ComfyUI render. The
  // background continuation does the same settle flow (failover engine
  // call, then the persistence block) and marks the job done/failed.
  const request: VideoGenRequest = {
    prompt,
    negativePrompt: req.negative_prompt,
    seed: req.seed,
    seconds: req.seconds,
    frames: req.frames,
    width: req.width,
    height: req.height,

    steps: req.steps,
    cfgScale: req.cfgScale,
    sampler: req.sampler_name,
    scheduler: req.scheduler,
    model: req.model,
    diffusion: req.diffusion,
    clip: req.clip,
    vae: req.vae,
    clipVision: req.clip_vision,
    modelPins,
  };

  // Deadline: the slowest candidate's generationTimeout. The quota gate
  // above already rejected providers-less config, so max() never sees [].
  const generationTimeoutMs = Math.max(...requestProviders.map((provider,) => provider.generationTimeout ?? 0),);
  if (discard.isDiscarded()) { return cancelledGenerationResponse(); }

  const scheduledFor = parseDeferTarget(req.scheduledFor, Date.now(),);
  if (scheduledFor === undefined) {
    return Response.json(
      { error: "scheduledFor must be a timestamp between 1s and 7 days from now", status: 400, },
      { status: 400, },
    );
  }

  const jobId = randomUUID();
  const job: VideoJob = {
    id: jobId,
    ownerId: userId,
    status: "pending",
    request,
    chatId: resolvedChatId,
    messageId: req.messageId,
    providers: [...requestProviders,],
    deadline: Date.now() + generationTimeoutMs,
    createdAt: Date.now(),
  };

  storeVideoJob(job,);
  getStore()?.track({
    id: jobId,
    method: "POST",
    routePattern: "/api/v1/generation/video",
    userId,
  },);

  if (scheduledFor !== null) {
    deferVideoJob(jobId, userId, scheduledFor,);
    getStore()?.defer?.(jobId, { userId, }, scheduledFor,);
  }

  // Registers the resume closure even for deferred jobs; the closure starts
  // nothing while the job is parked, but the lazy pump can re-enter it later.
  startVideoRender(job, {
    generationTimeout: generationTimeoutMs,
    resolveApiKey: userApiKeyResolver({ userId, config, db, },),
    database: db,
    uploadDir: config.assets.uploadDir,
    discard,
  },);

  // A new submit is one of the two lazy-pump points for due deferred jobs.
  pumpDueVideoJobs();

  return Response.json(
    { data: { jobId, status: scheduledFor === null ? "pending" : "deferred", scheduledFor, }, },
    { status: 202, },
  );
}

/**
 * Kick a stored video job through the existing dispatch gate. The stored
 * resume closure lets the lazy deferred pump re-enter the same path.
 * @param job - stored pending job
 * @param deps - render seams captured at submit time
 * @returns {void}
 */
export function startVideoRender(job: VideoJob, deps: {
  generationTimeout: number;
  resolveApiKey: VideoApiKeyResolver;
  database: Kysely<DB>;
  uploadDir: string;
  discard: DiscardOnCancelHandle;
  /** Injected queue verdict; production probes the shared honkbox cache. */
  queueDecision?: HonkboxQueueDecision;
},): void {
  if (job.started) { return; }
  const current = getVideoJob(job.id,);
  if (!current || current.status !== "pending") { return; }

  const run = (): void => {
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
      discard: deps.discard,
      queueDecision: deps.queueDecision,
    },).catch((error: unknown,) => {
      // Unreachable in practice (the continuation settles every path), but
      // an unhandled rejection would crash the process — mark failed instead.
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
 * @param jobId - job whose render is settling
 * @param handle - chat-side discard registration
 * @returns true when either cancellation path fired
 */
function isDiscarded(jobId: string, handle: DiscardOnCancelHandle,): boolean {
  return handle.isDiscarded() || getVideoJob(jobId,)?.discarded === true;
}

/**
 * Settle one submitted video job: per-box gate admission (local providers),
 * engine failover, then the persistence block, then mark the job done (or
 * failed with the engine/persist code). A render resolving after its
 * deadline reports failed/504. A waiter past the queue-wait ceiling reports
 * failed/429 — that ceiling applies at admission only, separate from the submit-based
 * deadline: `generationTimeoutMs` runs from submit (covering wait plus render), the ceiling
 * caps the wait for a box slot (see docs/spec/integrations/video-generation.md).
 * Authorization stays at the submit route: this continuation only settles
 * jobs that already passed the 401/403 checks; the queued job keeps its
 * submitter `ownerId` and the poll route still 404s foreign jobs.
 * @param job - submit-time snapshot consumed by the continuation
 * @returns {Promise<void>}
 */
async function runVideoRender(job: {
  jobId: string;
  prompt: string;
  providers: VideoProviderConfig[];
  /** Slowest candidate timeout, for the late-resolve timeout message. */
  generationTimeout: number;
  request: VideoGenRequest;
  resolveApiKey: VideoApiKeyResolver;
  database: Kysely<DB>;
  uploadDir: string;
  ownerId: string;
  chatId?: string;
  messageId?: string;
  discard: DiscardOnCancelHandle;
  /** Queue verdict from the submit seam; probed here when absent. */
  queueDecision?: HonkboxQueueDecision;
},): Promise<void> {
  const log = getChildLogger("video-gen",);
  let outcome: Awaited<ReturnType<typeof generateVideoWithFailover>> | undefined;
  try {
    await dispatchThroughVideoGate({
      providers: job.providers,
      queueDecision: job.queueDecision ??
        (process.env.HONKBOX_BASE_URL ? await honkboxVideoQueueDecision() : undefined),
      queueWaitMs: VIDEO_QUEUE_WAIT_MS,
      run: () =>
        generateVideoWithFailover(job.providers, job.request, job.resolveApiKey,).then(
          (settled,) => {
            outcome = settled;
          },
        ),
    },);
  } catch (error) {
    if (error instanceof VideoQueueWaitError) {
      log?.warn("video render refused at queue admission", {
        jobId: job.jobId,
        reason: error.reason,
      },);

      failVideoJob(job.jobId, error.message, error.status,);
      return;
    }

    // Engine failures stay inside `outcome` and settle below — this catch
    // never reinterprets them as admission refusals.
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

  if (isDiscarded(job.jobId, job.discard,)) {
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

  // Closure-narrowing: `outcome` is assigned inside the gate callback, so TS
  // cannot narrow it — bind the settled success once for the block below.
  const settled = outcome;

  const links = [
    ...(job.messageId ? [{ entityType: "message" as const, entityId: job.messageId, label: "generated", },] : []),
    ...(job.chatId ? [{ entityType: "chat" as const, entityId: job.chatId, label: "generated", },] : []),
  ];

  // A cancel landing between the post-settle discard check and the write
  // below would otherwise persist a clip nobody will watch: re-check on
  // the persist boundary and skip the write entirely when discarded.
  if (isDiscarded(job.jobId, job.discard,)) {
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
    // Per-run identity: a re-rendered prompt must mint a distinct asset
    // row, not collapse onto the byte-identical earlier row (image route
    // precedent). The job id is unique per submit, so it keys each clip.
    makeFilename: () => `${job.jobId}.${extensionForMime(settled.mimeType,)}`,
  },);

  const asset = persisted[0]?.asset;
  if (!asset) {
    log?.error("video asset persistence failed", undefined, { jobId: job.jobId, },);
    failVideoJob(job.jobId, "video asset persistence failed", 500,);
    return;
  }

  if (isDiscarded(job.jobId, job.discard,)) {
    // Cancel landed during the persist await: remove the just-written row +
    // file so a cancelled render never surfaces in the gallery. Cleanup runs
    // before the job goes terminal so a failed delete cannot strand it.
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
