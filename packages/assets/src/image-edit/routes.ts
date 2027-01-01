// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Five cohesive edit endpoints + wiring; handlers stay with their route table.
// size-allow: 455

/**
 * Image Edit API Routes — ComfyUI, sd-server + honkbox unified endpoints
 *
 * POST /api/v1/image-edit/run        — Execute a workflow template
 * GET  /api/v1/image-edit/templates  — List available templates
 * GET  /api/v1/image-edit/nodes      — Discover installed nodes
 * GET  /api/v1/image-edit/capabilities — List backend capabilities
 * GET  /api/v1/image-edit/health        — Health check backends
 * @module image-edit-routes
 */

import { getDatabase, } from "../../../../src/db";
import { discoverComfyUISampling, } from "../../../../src/generation/comfyui-sampling";
import { preflightRequest, } from "../../../../src/generation/preflight";
import { ensureWorkflowRegistry, } from "../../../../src/generation/workflow-library";
import {
  API_META,
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonResponse,
  parseBody,
} from "../../../../src/routes/http-utils";
import {
  ErrorResponse,
  imageEditBodyFields,
  ImageEditRunBody,
  type ImageEditRunBodyT,
  invalidImageParams,
  missingRequiredParams,
  validateImageEditBody,
} from "../../../../src/validation/schemas";
import { resolveEditApiKey, } from "./credentials";
import type { NodeDiscovery, } from "./node-availability";
import { streamImageEditProgress, } from "./progress-stream";
import {
  createHonkboxEditProvider,
  HONKBOX_EDIT_CAPABILITY_UNAVAILABLE,
  HONKBOX_EDIT_CAPABILITY_UNSUPPORTED,
  honkboxEditCapabilityGate,
  honkboxEndpointForImgEdit,
  honkboxProbeForImgEdit,
} from "./provider-selection";
import { ComfyUIEditProvider, } from "./providers/comfyui-provider";
import { ensureWorkflowFileTemplates, } from "./providers/comfyui-workflow-template";
import { SDServerEditProvider, } from "./providers/sd-server-provider";
import { authorizeRunLinkage, } from "./run-authz";
import type { HandleRunAuth, } from "./run-authz";
import { buildTemplateList, } from "./template-list";
import {
  registerBuiltinTemplates,
  registerConfigWorkflows,
  type TemplateRegistry,
  templateRegistry,
} from "./template-registry";
import { parseLoraString, } from "./templates/builtin/lora";
import type {
  ImageEditBackend,
  ImageEditExecuteOpts,
  ImageEditProvider,
  ImageEditRequest,
  WorkflowTemplate,
} from "./types";
import { hasSamplingParams, validateRunParams, } from "./validate-run-params";

import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { loadConfig, } from "../../../../src/config/load";
import { pickSdProvider, } from "../../../../src/config/schema";
import type { DB, } from "../../../../src/db/schema";

// ── Provider instances ───────────────────────────────────────

/** Shared ComfyUI edit provider — also the builder palette's upstream. */
export const comfyuiProvider = new ComfyUIEditProvider();
const sdServerProvider = new SDServerEditProvider();

/** Honkbox edit provider for the configured endpoint. Never throws: an
 * unconfigured or unreachable honkbox yields an unhealthy provider whose
 * health check resolves false, so the capabilities/health routes stay 200.
 * @returns a honkbox edit provider bound to the fresh setup probe
 */
async function honkboxProvider(
  database?: Kysely<DB>,
  deps?: HandleRunAuth["honkboxDeps"],
): Promise<ImageEditProvider> {
  const probeForImgEdit = deps?.probeForImgEdit ?? honkboxProbeForImgEdit;
  const createEditProvider = deps?.createEditProvider ?? createHonkboxEditProvider;
  try {
    const opts = database ? { config: loadConfig(), database, } : undefined;
    const endpoint = await honkboxEndpointForImgEdit(opts,);
    return createEditProvider(
      await probeForImgEdit(opts,),
      endpoint,
    );
  } catch {
    return createEditProvider(undefined,);
  }
}

/**
 * @param backend
 * @returns the shared provider instance for the backend
 * @throws {Error} when the backend is not a known {@link ImageEditBackend}
 */
async function getProvider(
  backend: ImageEditBackend,
  database?: Kysely<DB>,
  deps?: HandleRunAuth["honkboxDeps"],
): Promise<ImageEditProvider> {
  switch (backend) {
    case "comfyui": {
      return comfyuiProvider;
    }

    case "sd-server": {
      return sdServerProvider;
    }

    case "honkbox": {
      return honkboxProvider(database, deps,);
    }

    default: {
      throw new Error(`Unknown backend: ${backend as string}`,);
    }
  }
}

/** ComfyUI URL used for discovery — identical to the edit provider's pick. */
function comfyBaseUrl(): string {
  return pickSdProvider(loadConfig().generation.providers.sd, "edit",)?.baseUrl ??
    "http://127.0.0.1:8188";
}

/**
 * One validation pass over declared ranges and discovered sampling enums.
 * Discovery only runs for templates that actually declare a sampling axis.
 */
async function validateRunParameters(
  template: Pick<WorkflowTemplate, "parameters">,
  params: Record<string, unknown>,
): Promise<string[]> {
  const sampling = hasSamplingParams(template,)
    ? await discoverComfyUISampling(comfyBaseUrl(),)
    : null;

  return validateRunParams({ template, params, sampling, },);
}

// ── Route Handlers ───────────────────────────────────────────

/**
 * POST /api/v1/image-edit/run — Execute a workflow template
 *
 * Body: { template_id, backend, params, chatId?, messageId? }
 * @param request
 * @param opts
 * @param opts.database
 * @param opts.userId
 * @param opts.userRole
 * @param parsedBody - the body the HTTP boundary already parsed
 * @returns JSON envelope with results, or 401/403/4xx on gate failure.
 */
export async function handleRun(
  request: Request,
  opts?: HandleRunAuth,
  parsedBody?: unknown,
): Promise<Response> {
  const raw = parsedBody ?? (await parseBody<unknown>(request,));
  if (raw instanceof Response) { return raw; }

  // The gate comes first: an unauthenticated caller is told so whether or not
  // the body is well formed, exactly as before the shared schema existed.
  const gate = await authorizeRunLinkage(
    raw as Pick<ImageEditRequest, "chatId" | "messageId">,
    opts ?? {},
  );

  if (gate) { return gate; }

  // The shared schema is the boundary for every entry point: the HTTP route
  // validates the body against it, and so does this handler for the chain-run
  // executor, which calls `handleRun` directly.
  const validation = validateImageEditBody(raw,);
  if (!validation.ok) {
    const fields = validation.fields.filter((field,) => field !== "body");
    const message = fields.length > 0 ? `Invalid request body: ${fields.join(", ",)}` : "Invalid request body";
    return jsonError({ message, status: HttpStatus.BadRequest, },);
  }

  const params = validation.value.params ?? {};
  const body: ImageEditRequest = {
    template_id: validation.value.template_id,
    // The provider rejects an unknown backend, exactly as it always has.
    backend: validation.value.backend as ImageEditBackend,
    params,
    chatId: validation.value.chatId,
    messageId: validation.value.messageId,
  };

  const db = opts?.database ?? getDatabase();
  await ensureWorkflowRegistry(db,).catch(() => 0);
  // Operator-named configs/workflows edit templates register on first use,
  // mirroring the DB-backed library hydration above.
  await (opts?.loadFileTemplates ?? ensureWorkflowFileTemplates)();
  const template = templateRegistry.get(body.template_id,);
  if (!template) {
    return jsonError({ message: `Unknown template: ${body.template_id}`, status: HttpStatus.NotFound, },);
  }

  // Explicit honkbox runs clear the shipped imageOps gate before the adapter
  // is built or executed. Template compatibility is not a factor: the caller
  // named the backend. Non-honkbox backends never probe and stay unchanged.
  if (body.backend === "honkbox") {
    const probeForImgEdit = opts?.honkboxDeps?.probeForImgEdit ?? honkboxProbeForImgEdit;
    const gate = honkboxEditCapabilityGate(
      await probeForImgEdit({ config: loadConfig(), database: db, },),
    );

    if (gate === "unavailable") {
      return jsonError({
        message: HONKBOX_EDIT_CAPABILITY_UNAVAILABLE,
        code: ErrorCode.ServiceUnavailable,
        status: HttpStatus.ServiceUnavailable,
      },);
    }

    if (gate === "unsupported") {
      return jsonError({
        message: HONKBOX_EDIT_CAPABILITY_UNSUPPORTED,
        code: ErrorCode.BadRequest,
        status: HttpStatus.BadRequest,
      },);
    }
  }

  if (!template.backends.includes(body.backend,)) {
    return jsonError({
      message: `Template "${body.template_id}" does not support backend "${body.backend}"`,
      status: HttpStatus.BadRequest,
    },);
  }

  const provider = await getProvider(body.backend, db, opts?.honkboxDeps,);

  // One request-time gate before any backend executes: a malformed graph or
  // LoRA config is rejected for every provider (no failover probe billed).
  // ponytail: reuse the shipped validators; attention/bypass/mute are
  // operator decisions and deliberately not request fields here.
  // Today's callers carry LoRA as a params.loras STRING ("path:strength,..."),
  // parsed leniently at runtime. Parse it here so the preflight can gate it:
  // the boundary is STRICT (out-of-range strength -> 400) while the runtime
  // template build stays LENIENT (parser-dropped entries are silently
  // skipped, unchanged). Empty/whitespace/absent strings parse to [] and the
  // gate stays silent, matching prior behavior.
  const loraEntries = typeof body.params.loras === "string" && body.params.loras.trim().length > 0
    ? parseLoraString(body.params.loras,)
    : undefined;

  // A string workflow is a library name, not a graph — only graph objects
  // carry structure for the validator; names resolve downstream.
  const preflight = preflightRequest({
    workflow: typeof body.params.workflow === "object" && body.params.workflow !== null
      ? body.params.workflow
      : undefined,
    lora: body.params.lora,
    loraEntries,
  },);

  if (!preflight.ok) {
    return jsonError({ message: preflight.error, status: HttpStatus.BadRequest, },);
  }

  // The required-parameter and image-parameter checks live in the shared
  // schema module, so this route and the chain path cannot drift apart.
  const missing = missingRequiredParams(template, params,);
  if (missing.length > 0) {
    return jsonError({
      message: `Missing required parameters: ${missing.join(", ",)}`,
      status: HttpStatus.BadRequest,
    },);
  }

  const invalidImages = invalidImageParams(template, params,);
  if (invalidImages.length > 0) {
    return jsonError({
      message: `Invalid image parameters: ${invalidImages.join(", ",)}`,
      status: HttpStatus.BadRequest,
    },);
  }

  // Declared ranges/select values and both discovered sampling axes are
  // checked in one pass before build(). No shipped sampler array is used for
  // validation: discovery is the only source of installed enum values.
  const violations = await validateRunParameters(template, params,);
  if (violations.length > 0) {
    return jsonError({
      message: `Invalid parameters: ${violations.join("; ",)}`,
      status: HttpStatus.BadRequest,
    },);
  }

  try {
    // BYOK first: a stored user key wins, an absent row falls back to the
    // operator key, and a corrupt row throws ByoKeyDecryptError — aborting
    // here, before execute, so the operator credential is never billed.
    const config = loadConfig();
    const apiKey = await resolveEditApiKey({ userId: opts?.userId, config, db, },);

    const execute = (onProgress?: ImageEditExecuteOpts["onProgress"],) =>
      provider.execute(body, template, { ownerId: opts?.userId ?? "", apiKey, onProgress, },);

    // Accepting SSE keeps every pre-execute gate above (auth, validation,
    // preflight, BYOK) on the original JSON error shapes.
    const stream = streamImageEditProgress(request, (onProgress,) => execute(onProgress,),);
    if (stream) { return stream; }

    // The gate above guarantees `userId`; the owner is never read from the body.
    const results = await execute();
    return jsonResponse({ data: results, },);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error,);
    return jsonError({ message: `Image edit failed: ${message}`, status: HttpStatus.InternalServerError, },);
  }
}

/**
 * GET /api/v1/image-edit/templates — List available templates
 *
 * Query params: `backend` and `category`. The response shape (including the
 * per-template availability flag and the unreachable/zero-nodes distinction)
 * is documented on {@link buildTemplateList}.
 * @param request
 * @param deps - Injectable seams for tests; production uses the shared instances
 * @returns {Promise<Response>}
 */
export async function handleTemplates(
  request: Request,
  deps: {
    discovery?: () => Promise<NodeDiscovery>;
    registry?: TemplateRegistry;
    /** Injectable config-file hydration (tests): the shared memoized loader by default. */
    loadFileTemplates?: () => Promise<void>;
  } = {},
): Promise<Response> {
  await (deps.loadFileTemplates ?? ensureWorkflowFileTemplates)();
  const url = new URL(request.url,);

  return jsonResponse(
    await buildTemplateList({
      backend: url.searchParams.get("backend",) as ImageEditBackend | null,
      category: url.searchParams.get("category",),
    }, {
      registry: deps.registry ?? templateRegistry,
      discover: deps.discovery ?? (() => comfyuiProvider.discoverNodes()),
    },),
  );
}

/**
 * GET /api/v1/image-edit/nodes — Discover installed ComfyUI nodes
 * `status` distinguishes an unreachable server from an empty node list.
 * @returns {Promise<Response>}
 */
export async function handleNodes(): Promise<Response> {
  const discovery = await comfyuiProvider.discoverNodes();

  const sampling = await discoverComfyUISampling(comfyBaseUrl(),);

  // An unreachable ComfyUI is an advisory (empty dropdowns, validation
  // skipped), not a 500 on a route that only wanted to populate a select.
  const advisory = sampling.reachable
    ? sampling.advisory
    : `ComfyUI sampling discovery unavailable: ${sampling.advisory ?? "unreachable"}`;

  return jsonResponse({
    data: [...discovery.nodes,],
    samplers: sampling.samplers,
    schedulers: sampling.schedulers,
    ...(advisory ? { advisory, } : {}),
    status: discovery.reachable ? "ok" : "unreachable",
  },);
}

/**
 * GET /api/v1/image-edit/capabilities — List backend capabilities
 * @returns {Promise<Response>}
 */
export async function handleCapabilities(database?: Kysely<DB>,): Promise<Response> {
  const capabilities: Record<string, { healthy: boolean; features: string[] }> = {};

  try {
    capabilities.comfyui = {
      healthy: await comfyuiProvider.healthCheck(),
      features: await comfyuiProvider.listCapabilities(),
    };
  } catch {
    capabilities.comfyui = { healthy: false, features: [], };
  }

  try {
    capabilities["sd-server"] = {
      healthy: await sdServerProvider.healthCheck(),
      features: await sdServerProvider.listCapabilities(),
    };
  } catch {
    capabilities["sd-server"] = { healthy: false, features: [], };
  }

  try {
    const honkbox = await honkboxProvider(database,);
    capabilities.honkbox = {
      healthy: await honkbox.healthCheck(),
      features: await honkbox.listCapabilities(),
    };
  } catch {
    capabilities.honkbox = { healthy: false, features: [], };
  }

  return jsonResponse({ data: capabilities, },);
}

/**
 * GET /api/v1/image-edit/health — Quick health check for all backends
 * @returns {Promise<Response>}
 */
export async function handleHealth(database?: Kysely<DB>,): Promise<Response> {
  const [comfyuiHealthy, sdServerHealthy, honkboxHealthy,] = await Promise.allSettled([
    comfyuiProvider.healthCheck(),
    sdServerProvider.healthCheck(),
    honkboxProvider(database,).then((provider,) => provider.healthCheck()),
  ],);

  return jsonResponse({
    comfyui: comfyuiHealthy.status === "fulfilled" ? comfyuiHealthy.value : false,
    "sd-server": sdServerHealthy.status === "fulfilled" ? sdServerHealthy.value : false,
    honkbox: honkboxHealthy.status === "fulfilled" ? honkboxHealthy.value : false,
  },);
}

/** Error contract shared by the image-edit endpoints. */
const imageEditErrorResponses = {
  400: ErrorResponse,
  401: ErrorResponse,
  403: ErrorResponse,
  404: ErrorResponse,
  500: ErrorResponse,
  503: ErrorResponse,
};

/**
 * Mount the image-edit routes as an Elysia group.
 *
 * Registers built-in + config-driven workflow templates on first mount, then
 * exposes the unified ComfyUI / sd-server / honkbox image-edit endpoints.
 * @param opts
 * @param opts.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { "image-edit": { templates: { ...; }; }; }; } & { ...; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function imageEditRoutes(opts: { database: Kysely<DB> }, prefix = "/api",) {
  registerBuiltinTemplates();

  try {
    const cfg = loadConfig().templates.imageEdit;
    if (cfg?.workflows && Object.keys(cfg.workflows,).length > 0) {
      registerConfigWorkflows(cfg,);
    }
  } catch {
    // config absent — built-in templates remain available
  }

  return new Elysia({ name: "image-edit", },)
    // A body the shared schema rejects is a bad request, not a server error:
    // the run route has always answered 400 for a body it cannot use, and the
    // chain-run executor answers the same way for the same body.
    .onError((ctx,) => {
      if (ctx.code !== "VALIDATION" && ctx.code !== "PARSE") { return undefined; }

      ctx.set.status = HttpStatus.BadRequest;
      const value = (ctx as { body?: unknown }).body ?? (ctx.error as { value?: unknown }).value;
      const fields = imageEditBodyFields(value,).filter((field,) => field !== "body");
      const message = fields.length > 0 ? `Invalid request body: ${fields.join(", ",)}` : "Invalid request body";
      return { error: message, code: ErrorCode.BadRequest, meta: API_META, };
    },)
    .get(`${prefix}/image-edit/templates`, async ({ request, },) => {
      // DB-backed workflows are hydrated on first use, not at boot, so tests
      // and e2e (which never run start.ts) see the same list the server does.
      // A hydration failure must not blank the built-in templates.
      await ensureWorkflowRegistry(opts.database,).catch(() => 0);
      return handleTemplates(request,);
    }, {
      response: imageEditErrorResponses,
    },)
    .get(`${prefix}/image-edit/nodes`, () => handleNodes(), {
      response: imageEditErrorResponses,
    },)
    .get(`${prefix}/image-edit/capabilities`, () => handleCapabilities(opts.database,), {
      response: imageEditErrorResponses,
    },)
    .get(`${prefix}/image-edit/health`, () => handleHealth(opts.database,), {
      response: imageEditErrorResponses,
    },)
    .post(`${prefix}/image-edit/run`, async (ctx,) => {
      const auth = ctx as unknown as { userId?: string | null; userRole?: string | null };
      return handleRun(ctx.request, {
        database: opts.database,
        userId: auth.userId ?? undefined,
        userRole: auth.userRole ?? null,
      }, ctx.body as ImageEditRunBodyT,);
    }, {
      body: ImageEditRunBody,
      response: { ...imageEditErrorResponses, 422: ErrorResponse, },
      // The summary and the tag are what the generated OpenAPI document
      // publishes for this route; without them the served reference carries a
      // bare path and a body schema nobody can place.
      detail: { summary: "Run a workflow template", tags: ["Image Edit",], },
    },);
}
