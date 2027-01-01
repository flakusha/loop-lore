// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// One linear request pipeline; phase extraction would scatter the flow.
// size-allow: 704
import type { Kysely, } from "kysely";
import { extractImageMetadata, } from "../assets/metadata";
import { getAssetData, getOwnedAsset, persistGeneratedImages, } from "../assets/service";
import { deleteAsset, } from "../assets/service/delete";
import type { AssetLinkInput, } from "../assets/service/types";
import { bindGeneratedActorAvatar, } from "../characters/services/avatar-service";
import { loadConfig, } from "../config/load";
import { type Config, type ImageProviderConfig, listSdProviders, } from "../config/schema";
import { AssetType, } from "../db/enums";
import { getDatabase, } from "../db/index";
import type { DB, } from "../db/schema";
import { getLogger, } from "../logger";
import { canAccessNsfw, } from "../middleware/nsfw-gate/access";
import { resolveActorAccess, } from "../routes/actor-access";
import { resolveStoredComfyUIModelPins, } from "../routes/comfyui-models";
import { chatPausedResponse, isChatPaused, } from "./chat-pause";
import { emitGenerationProgressToChat, } from "./generation-progress";
import { isGenerationHeld, } from "./global-hold";

import { registerDiscardOnCancel, } from "./cancellation-actions/side-effects";
import type { DiscardOnCancelHandle, } from "./cancellation-actions/side-effects";
import {
  dispatchHonkboxImageJob,
  type HonkboxImageTarget,
  honkboxImageTarget,
} from "./honkbox-image-dispatch";
import { generateImagesWithFailover, type InitImage, } from "./image-engine";
import { appendAutoStartProviders, } from "./image-engine/auto-start-providers";
import { comfyUiFirstOrder, } from "./image-engine/comfyui-first";
import { listStoredComfyUIProviders, mergeComfyUISetups, } from "./image-engine/comfyui-setup";
import { listStoredSdCppProviders, mergeSdCppSetups, } from "./image-engine/sdcpp-setup";
import type { LoRAConfig, } from "./lora/types";
import { normalizeLoraConfigs, } from "./lora/validation";
import { assertComfyUIModelName, } from "./providers/comfyui-model-discovery";
import { userApiKeyResolver, } from "./providers/user-api-key";
import { cancelledGenerationResponse, refuseIfStorageFull, resolveGenerationChat, } from "./route-guards";
import {
  applyImageTemplate,
  getOwnedTemplate,
} from "./template-service";
import { type ImageTemplatePayload, parseTemplatePayload, } from "./template-types";

import { setAssetAsChatBackground, } from "../routes/chat-backgrounds/service";

import { getWorkflowDefaults, LEGACY_IMAGE_WORKFLOWS, resolveWorkflowForUseCase, } from "./workflow-selection";

import { validateImageGenNumericBody, } from "./image-gen-body";
import { draftImagePrompt, } from "./image-prompt-draft";
import type { DetailLevel, SdGenMode, } from "./prompt-templates/types";

import type { IngestHonkboxJobResultOutcome, } from "../integrations/honkbox";
import { asError, } from "../utils";

/**
 * Flat per-image byte estimate for the PRE-PROVIDER quota gate, taken before
 * the output size is known. One 1024x1024 PNG is roughly this big; refusing
 * here avoids paying for a generation this instance cannot store.
 */
const ESTIMATED_IMAGE_BYTES = 1_500_000;
/** Max prompt length accepted per request. */
const MAX_PROMPT = 2_000;

interface ImageGenBody {
  prompt?: string;
  chatId?: string;
  messageId?: string;
  size?: string;
  /** Numeric dimensions; preferred over the openai-shaped `size`. */
  width?: number;
  height?: number;
  /** ComfyUI scheduler axis, independent of `sampler_name`. */
  scheduler?: string;
  n?: number;
  output_format?: string;
  steps?: number;
  cfgScale?: number;
  sampler_name?: string;
  negative_prompt?: string;
  seed?: number;
  enable_hr?: boolean;
  hr_scale?: number;
  denoising_strength?: number;
  /** ComfyUI workflow name (filename without .json in configs/workflows/) */
  workflow?: string;
  /** Owning asset id of the img2img init image (ComfyUI path only). */
  init_image?: string;
  /** One or more LoRAs; a single object is accepted for compatibility. */
  lora?: LoRAConfig | LoRAConfig[];
  /** Picked ComfyUI model roles; each substitutes one graph placeholder. */
  model?: string;
  /** Honkbox grid-sweep axes (honkbox path only; validated in dispatch). */
  grid_axes?: { axis: string; values: (string | number)[] }[];
  /** Diffusion/UNET pick (request-side role matching the persisted pin). */
  diffusion?: string;
  clip?: string;
  vae?: string;
  clip_vision?: string;
  /** User image-prompt template id — renders `context` into the prompt. */
  templateId?: string;
  /** {{variable}} values substituted into the template body. */
  context?: Record<string, string>;
  /** Gen mode for an assistant-drafted prompt (default: last). */
  mode?: SdGenMode;
  /** Detail level for an assistant-drafted prompt (default: balanced). */
  detail?: DetailLevel;
  /**
   * Avatar Dogfood (slice 1): bind every generated image as a `generated`
   * avatar variant on this actor. Caller must own the actor; checked before
   * the provider runs so a refused request never pays for generation.
   */
  bindActorAvatar?: string;
  /**
   * When set (and `chatId` is present), bind the first generated image as the
   * chat's active background via a `static` catalog row. Chat access is
   * checked by `chatId` above; without `chatId` this flag is a no-op.
   */
  setAsChatBackground?: boolean;
}

/**
 * Resolve numeric dimensions from the request, falling back to the
 * openai-shaped `size` only when neither numeric field was sent.
 * @param req
 * @returns dimensions, or a 400-ready error for a malformed `size`
 */
function resolveDimensions(req: ImageGenBody,): { width?: number; height?: number; error?: string } {
  if (req.width !== undefined || req.height !== undefined || req.size === undefined) {
    return { width: req.width, height: req.height, };
  }

  const match = /^(\d+)[xX](\d+)$/.exec(req.size.trim(),);
  if (!match) {
    return { error: `Invalid size "${req.size}": expected "WIDTHxHEIGHT"`, };
  }

  return { width: Number(match[1],), height: Number(match[2],), };
}

/**
 * Avatar Dogfood (slice 1): bind persisted images as `generated` avatar
 * variants on an actor. The binding op unwinds its own rows on failure, so a
 * mid-bind error surfaces without a partial binding; the persisted assets
 * stay (they are ordinary gallery rows at this point).
 * @param db       Kysely database handle.
 * @param actorId  Owned actor the variants bind to (ownership proven upstream).
 * @param assetIds Persisted asset ids, in generation order.
 * @returns The created avatar ids in input order, or a 500 `Response` when
 *   the binding failed (logged, nothing half-bound).
 */
async function bindGeneratedVariants(
  db: Kysely<DB>,
  actorId: string,
  assetIds: string[],
): Promise<string[] | Response> {
  try {
    return await bindGeneratedActorAvatar(db, { actorId, assetIds, },);
  } catch (error) {
    getLogger().warn("avatar binding after image generation failed", {
      actorId,
      error: error instanceof Error ? error.message : String(error,),
    },);

    return Response.json(
      { error: "Image generated but avatar binding failed; no avatar was created.", status: 500, },
      { status: 500, },
    );
  }
}

/**
 * @param req - image request carrying optional model role picks
 * @returns validation error, or null when every pick fits its role
 */
function invalidModelPick(req: ImageGenBody,): string | null {
  for (
    const [role, name,] of [
      ["checkpoint", req.model,],
      ["diffusion", req.diffusion,],
      ["clip", req.clip,],
      ["vae", req.vae,],
      ["clip_vision", req.clip_vision,],
    ] as const
  ) {
    if (name === undefined) { continue; }
    try {
      assertComfyUIModelName(role, name,);
    } catch (error) {
      return asError(error,).message;
    }
  }

  return null;
}

/** Delete assets persisted just before a cancellation. The response is
 * already a cancellation, so a cleanup failure is only logged (mirrors the
 * video settle path).
 * @param database - handle owning the asset rows
 * @param uploadDir - root holding the stored files
 * @param assetIds - rows to remove
 */
async function discardPersistedAssets(
  database: Kysely<DB>,
  uploadDir: string,
  assetIds: readonly string[],
): Promise<void> {
  for (const assetId of assetIds) {
    try {
      await deleteAsset({ database, assetId, uploadDir, },);
    } catch (error) {
      getLogger().warn("cancelled image asset cleanup failed", { assetId, error: String(error,), },);
    }
  }
}

/** Artifacts of one landed honkbox ingest (asset rows already persisted). */
type HonkboxIngestArtifacts = Extract<IngestHonkboxJobResultOutcome, { ok: true }>[
  "artifacts"
];

/** Outcome of one honkbox image dispatch — cancelled/failed never create assets. */
export type HonkboxImageRun =
  | { readonly ok: true; readonly artifacts: HonkboxIngestArtifacts }
  | { readonly ok: false; readonly status: 409 | 502; readonly detail: string };

/** Options for one honkbox image dispatch (all generation knobs optional). */
export interface HonkboxImageRunOptions {
  readonly honkbox: HonkboxImageTarget;
  readonly database: Kysely<DB>;
  readonly uploadDir: string;
  readonly userId: string;
  readonly prompt: string;
  readonly negativePrompt?: string;
  readonly outputFormat: string;
  readonly size?: string;
  readonly width?: number;
  readonly height?: number;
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
  readonly model?: string;
  readonly gridAxes?: readonly { readonly axis: string; readonly values: readonly (string | number)[] }[];
  readonly links: readonly AssetLinkInput[];
  /** Caller cancellation; a route without a chat attempt omits it. */
  readonly signal?: AbortSignal;
}

/**
 * Run the honkbox-only image dispatch and landed ingest. Shared by the image
 * generation route and generic entity-picture routes (e.g. item pictures) so
 * both go through the SAME honkbox path: honkbox owns GPU admission and the
 * ingest persists the asset rows and links.
 */
export async function runHonkboxImage(opts: HonkboxImageRunOptions,): Promise<HonkboxImageRun> {
  let ingested;
  try {
    ingested = await dispatchHonkboxImageJob({
      ...opts.honkbox,
      prompt: opts.prompt,
      ...(opts.negativePrompt ? { negativePrompt: opts.negativePrompt, } : {}),
      outputFormat: opts.outputFormat,
      size: opts.size,
      width: opts.width,
      height: opts.height,
      ...(opts.n === undefined ? {} : { n: opts.n, }),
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
      database: opts.database,
      uploadDir: opts.uploadDir,
      ownerId: opts.userId,
      links: opts.links,
      signal: opts.signal,
    },);
  } catch (error) {
    return {
      ok: false,
      status: 502,
      detail: error instanceof Error ? `${error.name}: ${error.message}` : String(error,),
    };
  }

  if (!ingested.ok) {
    return ingested.reason === "cancelled"
      ? { ok: false, status: 409, detail: ingested.detail, }
      : { ok: false, status: 502, detail: ingested.detail, };
  }

  return { ok: true, artifacts: ingested.artifacts, };
}

/** Run the honkbox-only image path and return the same response shape. */
async function honkboxImageResponse(opts: {
  readonly honkbox: HonkboxImageTarget;
  readonly database: Kysely<DB>;
  readonly uploadDir: string;
  readonly userId: string;
  readonly prompt: string;
  readonly negativePrompt?: string;
  readonly outputFormat: string;
  readonly size?: string;
  readonly width?: number;
  readonly height?: number;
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
  readonly model?: string;
  readonly gridAxes?: readonly { readonly axis: string; readonly values: readonly (string | number)[] }[];
  readonly links: readonly AssetLinkInput[];
  readonly discard: DiscardOnCancelHandle;
},): Promise<Response> {
  const { honkbox, database, uploadDir, userId, links, discard, } = opts;
  if (discard.isDiscarded()) { return cancelledGenerationResponse(); }

  const run = await runHonkboxImage({
    honkbox,
    database,
    uploadDir,
    userId,
    prompt: opts.prompt,
    ...(opts.negativePrompt ? { negativePrompt: opts.negativePrompt, } : {}),
    outputFormat: opts.outputFormat,
    size: opts.size,
    width: opts.width,
    height: opts.height,
    ...(opts.n === undefined ? {} : { n: opts.n, }),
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
    links,
    signal: discard.signal,
  },);

  if (discard.isDiscarded()) {
    if (run.ok) {
      await discardPersistedAssets(
        database,
        uploadDir,
        run.artifacts.map((artifact,) => artifact.asset.id),
      );
    }

    return cancelledGenerationResponse();
  }

  if (!run.ok) {
    return Response.json({ error: run.detail, status: run.status, }, { status: run.status, },);
  }

  // ponytail: the honkbox path owns only the asset rows; avatar binding and
  // chat-background extras stay on the local inline path for now.
  return Response.json({
    data: run.artifacts.map((artifact,) => ({
      id: artifact.asset.id,
      url: `/api/v1/assets/${artifact.asset.id}/raw`,
      filename: artifact.asset.filename,
      mimeType: artifact.asset.mime_type,
      avatarId: null,
    })),
  },);
}

/** Probed image-generation dispatch targets (shared probe surface). */
export interface ImageProviderProbe {
  /** Ordered local failover candidates; empty on a honkbox-only deployment. */
  readonly sd: ImageProviderConfig[];
  /** Probed honkbox target; undefined when unavailable or unsupported. */
  readonly honkbox: HonkboxImageTarget | undefined;
}

/**
 * Probe the configured image-generation dispatch targets: the local sd
 * provider chain (stored setups merged over config) and the honkbox fallback
 * endpoint. Shared by the image generation route and the generic
 * entity-picture routes so provider selection cannot drift.
 */
export async function probeImageProviders(
  database: Kysely<DB>,
  config: Config,
): Promise<ImageProviderProbe> {
  const storedSd = await listStoredSdCppProviders(database,);
  const storedComfy = await listStoredComfyUIProviders(database,);
  const mergedSd = mergeSdCppSetups(config.generation.providers.sd, storedSd,);
  const merged = appendAutoStartProviders(mergeComfyUISetups(mergedSd, storedComfy,), config,);
  return {
    sd: listSdProviders(merged, "generate",),
    honkbox: await honkboxImageTarget({ config, database, },),
  };
}

/**
 * @param body
 * @param database
 * @param userId
 * @param userRole
 * @returns {Promise<Response>}
 */
export async function handleImageGeneration(
  body: unknown,
  database?: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
): Promise<Response> {
  const req = body as ImageGenBody;

  if (!userId) {
    return Response.json({ error: "Authentication required", status: 401, }, { status: 401, },);
  }

  // An inline workflow graph is not supported on the image boundary: the
  // engine would look the object up as a workflow filename and fail 502.
  if (req.workflow !== undefined && typeof req.workflow !== "string") {
    return Response.json({ error: "workflow must be a workflow name", status: 400, }, { status: 400, },);
  }

  // Numeric boundary validation: a malformed width/height/n/steps/cfgScale/
  // seed is a client error (400) before the quota gate and provider dispatch —
  // never a 502 provider failure or a silent zero-image run.
  const bodyCheck = validateImageGenNumericBody(body,);
  if (!bodyCheck.ok) {
    return Response.json(
      { error: `Invalid request field(s): ${bodyCheck.fields.join(", ",)}`, status: 400, },
      { status: 400, },
    );
  }

  // Normalize + validate LoRAs at the boundary; bad strengths never reach generation.
  const lora = normalizeLoraConfigs(req.lora,);
  if (!lora.ok) { return Response.json({ error: lora.error, status: 400, }, { status: 400, },); }

  const modelPickError = invalidModelPick(req,);
  if (modelPickError) {
    return Response.json({ error: modelPickError, status: 400, }, { status: 400, },);
  }

  // A malformed `size` is a 400 at the boundary, before any DB, gate or
  // provider work — never a silent fallback to the operator's config default.
  const { width, height, error: sizeError, } = resolveDimensions(req,);
  if (sizeError) {
    return Response.json({ error: sizeError, status: 400, }, { status: 400, },);
  }

  // Authorization: when linked to a chat, only admin, creator, or a
  // participant may generate images for it — otherwise a user could
  // attach generated assets to a foreign chat (IDOR write).
  // (BUG-generation-control-plane-routes-lack-authorization)
  const db = database ?? getDatabase();
  // Media generation is NSFW-capable: require the same base NSFW access
  // (global toggle, moderation state, age gate) as the chat/generation routes.
  const nsfwAccess = await canAccessNsfw(db, loadConfig(), userId,);
  if (!nsfwAccess.allowed) {
    return Response.json(
      { error: `NSFW access denied: ${nsfwAccess.reason ?? "unknown"}`, status: 403, },
      { status: 403, },
    );
  }

  const resolvedChatId = await resolveGenerationChat(db, req, userId, userRole,);
  if (resolvedChatId instanceof Response) { return resolvedChatId; }

  // Avatar Dogfood (slice 1): binding generated art onto an actor is a write
  // against that actor, so prove ownership BEFORE the provider call — a
  // refused request must never pay for generation. resolveActorAccess answers
  // 404 for a missing actor and 403 for a foreign one (no existence oracle).
  if (req.bindActorAvatar) {
    const denied = await resolveActorAccess(database ?? getDatabase(), req.bindActorAvatar, userId,);
    if (denied) { return denied; }
  }

  // Global hold after every authorization/eligibility refusal (401/403/404/
  // NSFW) so a paused system never masks them; before any provider work.
  if (await isGenerationHeld(db,)) {
    return Response.json({ error: "Generation is paused by the operator - try again later", status: 409, }, {
      status: 409,
    },);
  }

  // Per-chat pause hold after chat resolution (no pause oracle) and before
  // any provider, quota or job work.
  if (resolvedChatId && await isChatPaused(db, resolvedChatId,)) { return chatPausedResponse(); }

  // FEAT-065-IMG: a user template renders the final prompt from {{variables}}
  // when provided; the raw `prompt` field is then optional.
  let prompt = req.prompt;
  let negativePrompt = req.negative_prompt;
  if (req.templateId) {
    const row = await getOwnedTemplate(db, req.templateId, userId,);
    if (!row) {
      return Response.json({ error: "Template not found", status: 404, }, { status: 404, },);
    }

    const payload = parseTemplatePayload(row.payload, row.modality,);
    if (row.modality !== "image" || !payload) {
      return Response.json(
        { error: "Template is not an image template", status: 400, },
        { status: 400, },
      );
    }

    const rendered = applyImageTemplate(payload as ImageTemplatePayload, req.context ?? {},);
    prompt = rendered.prompt;
    negativePrompt = negativePrompt ?? rendered.negativePrompt;
  }

  // Assistant prompt drafting: a chat-scoped request with no explicit prompt
  // or template gets a drafted prompt RETURNED for admission instead of raw
  // text. Nothing reaches a provider here: the caller confirms the draft and
  // re-submits it explicitly, so the raw-prompt path below stays unchanged.
  if (!prompt && resolvedChatId) {
    const draft = await draftImagePrompt({
      database: db,
      config: loadConfig(),
      chatId: resolvedChatId,
      userId,
      mode: req.mode,
      detail: req.detail,
    },);

    if (!draft) {
      return Response.json(
        { error: "image_prompt_draft_unavailable", status: 422, },
        { status: 422, },
      );
    }

    return Response.json({
      requiresConfirmation: true,
      draft: { ...draft, prompt: draft.prompt.slice(0, MAX_PROMPT,), },
    },);
  }

  // Concatenation (not a template literal): the size gate scans with
  // ts.createScanner, which mis-lexes an interpolated template tail and
  // recounts following comment lines as code.
  if (!prompt || prompt.length > MAX_PROMPT) {
    return Response.json(
      { error: "prompt must be 1.." + MAX_PROMPT + " characters", status: 400, },
      { status: 400, },
    );
  }

  const config = loadConfig();
  // Shared probe (the generic entity-picture routes use it too): stored
  // local-engine setups (admin setup surface) join the config-file providers,
  // replacing same-name entries — one indexed query per family. A honkbox-only
  // deployment has no local sd provider; the probed endpoint is the fallback
  // dispatch target, never a second job alongside a local one.
  const { sd: configuredSd, honkbox, } = await probeImageProviders(db, config,);

  // Init image (img2img): reference an asset by id only. Ownership is proven
  // before any bytes are read, so a caller cannot name an arbitrary path or
  // borrow another user's asset. A missing/foreign/deleted asset fails here.
  let initImage: InitImage | undefined;
  if (req.init_image) {
    const owned = await getOwnedAsset(db, req.init_image, userId,);
    if (!owned) {
      return Response.json({ error: "Init image not found", status: 404, }, { status: 404, },);
    }

    let buffer: Buffer | null;
    try {
      buffer = await getAssetData(db, req.init_image, config.assets.uploadDir,);
    } catch {
      // Encrypted assets need a chat key this route does not carry — fail
      // cleanly instead of leaking a decryption error to the caller.
      return Response.json({ error: "Init image could not be read", status: 400, }, { status: 400, },);
    }

    if (!buffer) {
      return Response.json({ error: "Init image not found", status: 404, }, { status: 404, },);
    }

    initImage = { assetId: req.init_image, buffer, };
  }

  if (configuredSd.length === 0 && !honkbox) {
    return Response.json(
      {
        error:
          "No image generation provider configured. Set config.generation.providers.sd or the honkbox provider in your config file.",
        status: 501,
      },
      { status: 501, },
    );
  }

  // ComfyUI-first opt-in (TASK-sd-cpp-provider): when the knob is on, ComfyUI
  // candidates order ahead of the chain. Pure ordering — the walk's discovery
  // gate still skips an unreachable ComfyUI with the structured reason.
  //
  // LoRA opt-in: only comfyui + sd-server/sdcpp support it — restrict the
  // failover candidates to capable backends instead of rejecting the request
  // outright when the top pick cannot serve a LoRA run. When NO configured
  // backend can serve the run the request is refused, and the message names
  // the families that refused it: an operator reading a 400 needs to know
  // which backend has to change.
  const sdCandidates = comfyUiFirstOrder(
    lora.configs
      ? configuredSd.filter((p,) => p.apiFamily === "comfyui" || p.apiFamily === "sdcpp")
      : configuredSd,
    config.generation.imageRouting?.comfyUiFirst,
  );

  if (lora.configs && sdCandidates.length === 0) {
    const refusing = [...new Set(configuredSd.map((p,) => p.apiFamily),),].join(", ",);
    return Response.json(
      {
        error: `LoRA is not supported by the configured image backend(s) (${refusing}). Use comfyui or sd-server.`,
        status: 400,
      },
      { status: 400, },
    );
  }

  // An init image is meaningful only on the ComfyUI workflow path. Limit
  // candidates so a non-ComfyUI failover target cannot silently run txt2img.
  const editCandidates = initImage
    ? sdCandidates.filter((p,) => p.apiFamily === "comfyui")
    : sdCandidates;

  if (initImage && editCandidates.length === 0) {
    return Response.json(
      { error: "An init image requires a ComfyUI generation provider", status: 400, },
      { status: 400, },
    );
  }

  // Persisted picks are per provider instance: resolving by name keeps a
  // failover candidate from inheriting another instance's model selection.
  const modelPins = await resolveStoredComfyUIModelPins(
    db,
    userId,
    [...new Set(editCandidates.filter((p,) => p.apiFamily === "comfyui").map((p,) => p.name),),],
  );

  const n = Math.min(req.n ?? 1, 4,);
  const outputFormat = req.output_format ?? "png";

  // Pre-provider quota gate: pay nothing for an image this instance cannot
  // store. Off by default (no budget row -> one query, no effect).
  const quotaRefusal = await refuseIfStorageFull({
    database: db,
    uploadDir: config.assets.uploadDir,
    estimatedBytes: ESTIMATED_IMAGE_BYTES * n,
    assetType: AssetType.Image,
  },);

  if (quotaRefusal) { return quotaRefusal; }

  // An explicit workflow name is a boundary input: validate it against the
  // image defaults + configured ComfyUI workflows so a typo is a 400, not a
  // provider 502 from the loader. Provider workflows are included regardless
  // of purpose (listSdProviders orders but does not exclude); image.edit
  // registry templates belong to the separate image-edit route.
  if (req.workflow !== undefined) {
    const allowed = new Set([
      ...getWorkflowDefaults()["image.generate"].supported,
      ...getWorkflowDefaults()["image.edit"].supported,
      ...LEGACY_IMAGE_WORKFLOWS,
      ...configuredSd.map((provider,) => provider.workflow).filter(
        (id,): id is string => typeof id === "string" && id.length > 0,
      ),
    ],);

    if (!allowed.has(req.workflow,)) {
      return Response.json({ error: "unsupported workflow: " + req.workflow, status: 400, }, { status: 400, },);
    }
  }

  // Registered only after every refusal-prone check: an early 400/403/404/409/501
  // must not leave a side-effect job in the active attempt map.
  const discard = registerDiscardOnCancel(resolvedChatId, "image-queue",);

  const links = [
    ...(req.messageId
      ? [{ entityType: "message" as const, entityId: req.messageId, label: "generated", },]
      : []),
    ...(resolvedChatId
      ? [{ entityType: "chat" as const, entityId: resolvedChatId, label: "generated", },]
      : []),
  ];

  // Honkbox owns GPU admission: dispatch once, then let the landed ingest
  // contract verify and persist the artifact. Local providers keep their
  // existing inline path unchanged.
  if (honkbox && editCandidates.length === 0) {
    return await honkboxImageResponse({
      honkbox,
      database: db,
      uploadDir: config.assets.uploadDir,
      userId,
      prompt,
      ...(negativePrompt ? { negativePrompt, } : {}),
      outputFormat,
      size: req.size,
      width,
      height,
      n,
      samplerName: req.sampler_name,
      schedulerName: req.scheduler,
      scheduler: req.scheduler,
      cfgScale: req.cfgScale,
      steps: req.steps,
      seed: req.seed,
      enableHr: req.enable_hr,
      hrScale: req.hr_scale,
      denoise: req.denoising_strength,
      model: req.model,
      gridAxes: req.grid_axes,
      links,
      discard,
    },);
  }

  // Workflow precedence: explicit body field > stored user selection > config
  // default. The resolver owns the DB read and config fallback; this route
  // only decides whether an explicit request bypasses it.
  const workflow = req.workflow ?? await resolveWorkflowForUseCase({
    database: db,
    userId,
    useCase: "image.generate",
    fallback: req.workflow,
  },);

  const outcome = await generateImagesWithFailover(
    editCandidates,
    "generate",
    {
      prompt,
      n,
      size: req.size,
      width,
      height,
      scheduler: req.scheduler,
      outputFormat,
      steps: req.steps,
      cfgScale: req.cfgScale,
      samplerName: req.sampler_name,
      schedulerName: req.scheduler,
      negativePrompt,
      seed: req.seed,
      enableHr: req.enable_hr,
      hrScale: req.hr_scale,
      denoise: req.denoising_strength,
      workflow,
      initImage,
      lora: lora.configs,
      model: req.model,
      diffusion: req.diffusion,
      clip: req.clip,
      vae: req.vae,
      clipVision: req.clip_vision,
      modelPins,
      ...(resolvedChatId
        ? {
          onProgress: (event,) => {
            emitGenerationProgressToChat(resolvedChatId, event,);
          },
        }
        : {}),
    },
    userApiKeyResolver({ userId, config, db, },),
  );

  if (!outcome.ok) {
    return Response.json(
      { error: outcome.error, status: outcome.status, },
      { status: outcome.status, },
    );
  }

  const { images, mimeType, } = outcome;

  if (discard.isDiscarded()) { return cancelledGenerationResponse(); }

  const persisted = await persistGeneratedImages({
    database: db,
    uploadDir: config.assets.uploadDir,
    images,
    mimeType,
    ownerId: userId,
    altText: (_index, buffer,) => {
      const meta = extractImageMetadata(buffer,);
      return `Generated: ${meta.width}x${meta.height} ${meta.format}`;
    },
    links,
    perceptualHash: config.assets.perceptualHash,
  },);

  if (discard.isDiscarded()) {
    await discardPersistedAssets(db, config.assets.uploadDir, persisted.map(({ asset, },) => asset.id),);
    return cancelledGenerationResponse();
  }

  // Avatar Dogfood (slice 1): bind each persisted image as a `generated`
  // avatar variant on the target actor (see bindGeneratedVariants).
  const bound = req.bindActorAvatar
    ? await bindGeneratedVariants(db, req.bindActorAvatar, persisted.map(({ asset, },) => asset.id),)
    : null;

  if (bound instanceof Response) { return bound; }
  const avatarIds = bound ?? [];

  // Persist the first generated image as the chat's active background when
  // requested. Deliberately scoped to an explicit `chatId`, not the
  // message-linked `resolvedChatId`: a background write is opt-in per chat.
  if (req.setAsChatBackground && req.chatId && persisted.length > 0) {
    await setAssetAsChatBackground({
      database: db,
      chatId: req.chatId,
      assetId: persisted[0]!.asset.id,
    },);
  }

  const assets = persisted.map(({ asset, }, index,) => ({
    id: asset.id,
    url: `/api/v1/assets/${asset.id}/raw`,
    filename: asset.filename,
    mimeType: asset.mime_type,
    avatarId: avatarIds[index] ?? null,
  }));

  return Response.json({ data: assets, },);
}
