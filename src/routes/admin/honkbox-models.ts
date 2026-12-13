// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GET /api/v1/admin/honkbox/models|catalog|fit|downloads — read-only admin
 * surface over the L1 model-lifecycle bridge (PLAN-honkbox-model-lifecycle
 * section 4/L1). Mirrors honkbox-status.ts: same `admin.system` guard,
 * endpoint and cached-probe seams, and an explicit unavailable state at
 * HTTP 200 — never a 500, never fake-empty success. No mutation exists here
 * (no refresh, delete, unload or download-create); the bridge is GET-only.
 *
 * Bridge `detail` strings are never forwarded (a transport error can embed
 * the endpoint URL) and `data` passes through a route-layer scrub dropping
 * URL/path/credential-shaped keys, since the bridge returns parsed `unknown`.
 */
import { type Context, Elysia, t, } from "elysia";
import {
  getHonkboxCapabilities,
  type HonkboxCapabilities,
  type HonkboxProbeResult,
} from "../../integrations/honkbox/capabilities";
import { type HonkboxEndpoint, resolveHonkboxEndpoint, } from "../../integrations/honkbox/endpoint";
import {
  createHonkboxModelLifecycleBridge,
  type HonkboxModelLifecycleBridge,
  type HonkboxModelReadOperation,
  type HonkboxModelReadResult,
} from "../../integrations/honkbox/model-lifecycle";
import { ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, withPermissionAuth, } from "../http-utils";
import type { AuthContext, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";

/** Auth fields populated by the global derive; tests inject the same shape. */
type Ctx = Context & AuthContext;

/** Route params for the two per-item reads; absent on the list reads. */
type ParamCtx = Ctx & { readonly params?: Readonly<Record<string, string>> };

/** Test seams; production uses the provider config, cached probe and bridge. */
export interface HonkboxModelsRouteOpts extends AdminRouteOpts {
  /** Resolve the configured endpoint. Omitted means read config + DB. */
  readonly resolveEndpoint?: () => Promise<HonkboxEndpoint | undefined>;
  /** Probe capabilities. Omitted means the shared cached probe. */
  readonly probe?: (endpoint: HonkboxEndpoint,) => Promise<HonkboxProbeResult>;
  /** Build the read bridge. Omitted means the real gated bridge. */
  readonly createBridge?: (
    endpoint: HonkboxEndpoint,
    capabilities: HonkboxCapabilities | undefined,
  ) => HonkboxModelLifecycleBridge;
}

/** Bridge reason codes plus the route-layer success marker. */
type HonkboxModelReadState =
  | "ok"
  | "unavailable"
  | "invalid-base-url"
  | "unreachable"
  | "http-error"
  | "malformed-response";

/** Sanitized read projection — no raw URL, credential, path or bridge detail. */
interface HonkboxModelReadView {
  readonly operation: HonkboxModelReadOperation;
  readonly ok: boolean;
  readonly state: HonkboxModelReadState;
  readonly httpStatus: number | null;
  readonly probeReason: string | null;
  readonly data: unknown;
}

const HonkboxModelReadResponse = t.Object({
  operation: t.Union([
    t.Literal("models",),
    t.Literal("catalog",),
    t.Literal("fit",),
    t.Literal("modelFit",),
    t.Literal("downloads",),
    t.Literal("download",),
  ],),
  ok: t.Boolean(),
  state: t.Union([
    t.Literal("ok",),
    t.Literal("unavailable",),
    t.Literal("invalid-base-url",),
    t.Literal("unreachable",),
    t.Literal("http-error",),
    t.Literal("malformed-response",),
  ],),
  httpStatus: t.Union([t.Integer(), t.Null(),],),
  probeReason: t.Union([t.String(), t.Null(),],),
  data: t.Unknown(),
},);

/** Keys whose values can carry a URL, host path or credential. */
const RAW_KEY = /(path|url|uri|endpoint|token|secret|credential|password|passwd|authorization|api[-_]?key|host)/i;

/**
 * Drop URL/path/credential-shaped keys recursively; scalars pass through.
 * @param value - parsed bridge payload
 * @returns the scrubbed payload safe for an admin response
 */
function scrub(value: unknown,): unknown {
  if (Array.isArray(value,)) { return value.map((entry,) => scrub(entry,)); }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry,] of Object.entries(value as Record<string, unknown>,)) {
      if (!RAW_KEY.test(key,)) { out[key] = scrub(entry,); }
    }

    return out;
  }

  return value;
}

/**
 * Build the explicit non-ok view; never forwards bridge `detail`.
 * @param operation - the bridge operation that was attempted
 * @param state - reason code from the bridge or route layer
 * @param httpStatus - upstream status when the bridge reported one
 * @param probeReason - probe/config reason code when degradation came from there
 * @returns the unavailable projection
 */
function failedRead(
  operation: HonkboxModelReadOperation,
  state: Exclude<HonkboxModelReadState, "ok">,
  httpStatus: number | null,
  probeReason: string | null,
): HonkboxModelReadView {
  return { operation, ok: false, state, httpStatus, probeReason, data: null, };
}

/**
 * Run one gated bridge read, failing closed to an explicit unavailable view.
 * @param opts - route options with optional test seams
 * @param operation - bridge operation named in the view
 * @param run - the bridge call
 * @returns the sanitized projection
 */
async function readModelOp(
  opts: HonkboxModelsRouteOpts,
  operation: HonkboxModelReadOperation,
  run: (bridge: HonkboxModelLifecycleBridge,) => Promise<HonkboxModelReadResult>,
): Promise<HonkboxModelReadView> {
  let endpoint: HonkboxEndpoint | undefined;
  try {
    endpoint = await (opts.resolveEndpoint ?? (() => resolveHonkboxEndpoint(opts,)))();
  } catch {
    return failedRead(operation, "unavailable", null, "config-unavailable",);
  }

  if (!endpoint?.baseUrl?.trim()) {
    return failedRead(operation, "unavailable", null, "not-configured",);
  }

  let capabilities: HonkboxCapabilities | undefined;
  let probeReason: string | null = null;
  try {
    const probe = await (opts.probe ?? ((target,) => getHonkboxCapabilities(target,)))(endpoint,);
    if (probe.ok) {
      capabilities = probe.capabilities;
    } else {
      probeReason = probe.reason;
    }
  } catch {
    probeReason = "probe-failed";
  }

  const bridge = (opts.createBridge ?? ((target, caps,) =>
    createHonkboxModelLifecycleBridge({
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      capabilities: caps,
    },)))(endpoint, capabilities,);

  const result = await run(bridge,);
  if (!result.ok) {
    return failedRead(operation, result.reason, result.httpStatus ?? null, probeReason,);
  }

  return {
    operation,
    ok: true,
    state: "ok",
    httpStatus: null,
    probeReason,
    data: scrub(result.data,),
  };
}

/** Run one read through the admin.system guard; the view rides as JSON. */
async function handleRead(
  ctx: ParamCtx,
  opts: HonkboxModelsRouteOpts,
  operation: HonkboxModelReadOperation,
  run: (bridge: HonkboxModelLifecycleBridge, param: string,) => Promise<HonkboxModelReadResult>,
): Promise<Response> {
  const paramKey = operation === "modelFit" ? "slug" : operation === "download" ? "id" : "";
  const param = paramKey ? (ctx.params?.[paramKey] ?? "") : "";
  const result = await withPermissionAuth(
    ctx,
    "admin.system",
    () => readModelOp(opts, operation, (bridge,) => run(bridge, param,),),
  );

  return result instanceof Response ? result : jsonResponse(result,);
}

const READ_RESPONSE = { 200: HonkboxModelReadResponse, 403: ErrorResponse, };

/**
 * Read-only honkbox model-lifecycle admin plugin (L1 follow-up wiring).
 * @param opts - shared admin options plus optional test seams
 * @param prefix - mount prefix; the v1 surface passes "/api/v1"
 * @returns the Elysia plugin
 */
export function honkboxModelsRoutes(opts: HonkboxModelsRouteOpts, prefix = "/api/v1",) {
  return new Elysia({ name: "admin-honkbox-models", },)
    .get(
      `${prefix}/admin/honkbox/models`,
      (ctx,) => handleRead(ctx as unknown as ParamCtx, opts, "models", (bridge,) => bridge.listModels(),),
      {
        detail: {
          summary: "List honkbox installed models",
          description: "Read-only L1 bridge read; unavailable is reported in-band, never as fake-empty success.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/catalog`,
      (ctx,) => handleRead(ctx as unknown as ParamCtx, opts, "catalog", (bridge,) => bridge.listCatalog(),),
      {
        detail: {
          summary: "List honkbox curated catalog",
          description: "Read-only L1 bridge read; unavailable is reported in-band.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/fit`,
      (ctx,) => handleRead(ctx as unknown as ParamCtx, opts, "fit", (bridge,) => bridge.getFit(),),
      {
        detail: {
          summary: "Read honkbox host fit advice",
          description: "Fit is advice for the honkbox host, not loop-lore ranking. Read-only.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/models/:slug/fit`,
      (ctx,) => handleRead(ctx as unknown as ParamCtx, opts, "modelFit", (bridge, slug,) => bridge.getModelFit(slug,),),
      {
        detail: {
          summary: "Read honkbox fit for one model slug",
          description: "Read-only L1 bridge read; gated on advertised model fit.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/downloads`,
      (ctx,) => handleRead(ctx as unknown as ParamCtx, opts, "downloads", (bridge,) => bridge.listDownloads(),),
      {
        detail: {
          summary: "List honkbox download jobs",
          description: "Read-only L1 bridge read of server-side download jobs; creates nothing.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/downloads/:id`,
      (ctx,) => handleRead(ctx as unknown as ParamCtx, opts, "download", (bridge, id,) => bridge.getDownload(id,),),
      {
        detail: {
          summary: "Read one honkbox download job",
          description: "Read-only L1 bridge read; gated on advertised download providers.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    );
}
