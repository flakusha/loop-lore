// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 284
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
import { getStore, } from "../async/store-registry";
import { callAux, } from "../aux-pipeline/runner";
import { loadConfig, } from "../config/load";
import { getDatabase, } from "../db/index";
import type { DB, } from "../db/schema";
import { canAccessNsfw, } from "../middleware/nsfw-gate/access";
import { resolveStoredComfyUIModelPins, } from "../routes/comfyui-models";
import { registerDiscardOnCancel, } from "./cancellation-actions/side-effects";
import { chatPausedResponse, isChatPaused, } from "./chat-pause";
import { isGenerationHeld, } from "./global-hold";
import { parseDeferTarget, } from "./job-control";
import { formatMinimaxPrompt, minimaxModeForWorkflow, } from "./minimax/prompt-format";
import { preflightRequest, } from "./preflight";
import { userApiKeyResolver, } from "./providers/user-api-key";
import {
  cancelledGenerationResponse,
  refuseIfStorageFull,
  requireObjectBody,
  resolveGenerationChat,
} from "./route-guards";
import { getOwnedTemplate, } from "./template-service";
import { parseTemplatePayload, type SimpleTemplatePayload, } from "./template-types";
import type { VideoGenRequest, } from "./video-engine";
import {
  ESTIMATED_VIDEO_BYTES,
  MAX_PROMPT,
  renderVideoPrompt,
  validateVideoGenNumericBody,
  type VideoGenBody,
} from "./video-gen-request";
import { startVideoRender, } from "./video-gen-settle";
import { deferVideoJob, pumpDueVideoJobs, storeVideoJob, type VideoJob, } from "./video-jobs";
import { getWorkflowDefaults, resolveWorkflowForUseCase, } from "./workflow-selection";

export { startVideoRender, } from "./video-gen-settle";
export { handleVideoGenerationStatus, } from "./video-gen-status";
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

  const badBody = requireObjectBody(body,);
  if (badBody) { return badBody; }
  const req = body as VideoGenBody;

  // `workflow` is a workflow NAME here, never an inline graph: the provider
  // loader resolves it by name, so an object would silently render the
  // default workflow instead. Reject it at the boundary.
  if (req.workflow !== undefined && typeof req.workflow !== "string") {
    return Response.json({ error: "workflow must be a workflow name string", status: 400, }, { status: 400, },);
  }

  const numeric = validateVideoGenNumericBody(body,);
  if (!numeric.ok) {
    return Response.json(
      { error: `invalid numeric fields: ${numeric.fields.join(", ",)}`, status: 400, },
      { status: 400, },
    );
  }

  // Reject a malformed LoRA payload before any job is stored or a provider
  // is submitted. Failure follows this route's existing 4xx envelope.
  const preflight = preflightRequest({ lora: req.lora, },);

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

  const resolvedChatId = await resolveGenerationChat(db, req, userId, userRole,);
  if (resolvedChatId instanceof Response) { return resolvedChatId; }

  const config = loadConfig();
  // Media generation is NSFW-capable: require the same base NSFW access
  // (global toggle, moderation state, age gate) as the chat/generation routes.
  const nsfwAccess = await canAccessNsfw(db, config, userId,);
  if (!nsfwAccess.allowed) {
    return Response.json(
      { error: `NSFW access denied: ${nsfwAccess.reason ?? "unknown"}`, status: 403, },
      { status: 403, },
    );
  }

  // Global hold after chat resolution and the NSFW gate so a paused system
  // never masks their 403/404 refusals; before any provider or job work.
  if (await isGenerationHeld(db,)) {
    return Response.json({ error: "Generation is paused by the operator - try again later", status: 409, }, {
      status: 409,
    },);
  }

  // Per-chat pause hold after chat resolution (no pause oracle) and before
  // any provider, quota or job work.
  if (resolvedChatId && await isChatPaused(db, resolvedChatId,)) { return chatPausedResponse(); }

  // Parse the defer target before any template, AUX or provider work: an
  // unacceptable schedule must not pay for a request it will reject.
  const scheduledFor = parseDeferTarget(req.scheduledFor, Date.now(),);
  if (scheduledFor === undefined) {
    return Response.json(
      { error: "scheduledFor must be a timestamp between 1s and 7 days from now", status: 400, },
      { status: 400, },
    );
  }

  const providers = config.generation.providers.video;

  // Workflow precedence: explicit body field > stored user selection > config
  // default. Config is process-global: copy every provider before overriding
  // its workflow so one user's selection cannot leak into another request.
  const workflowName = req.workflow;
  const workflow = workflowName ?? await resolveWorkflowForUseCase({
    database: db,
    userId,
    useCase: "video.generate",
    fallback: providers?.[0]?.workflow,
  },);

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

  // Register the chat cancel handle only after every refusal-prone check:
  // a rejected request must not leave a side-effect entry behind.
  const discard = registerDiscardOnCancel(resolvedChatId, "other",);
  if (discard.isDiscarded()) { return cancelledGenerationResponse(); }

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
  await pumpDueVideoJobs();

  return Response.json(
    { data: { jobId, status: scheduledFor === null ? "pending" : "deferred", scheduledFor, }, },
    { status: 202, },
  );
}
