// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 446
// Cohesive honkbox admin surface: lifecycle reads and catalog/download proxies
// share the scrubbed view types and one plugin registration; a route split is
// tracked as a follow-up.

/**
 * GET /api/v1/admin/honkbox/models|catalog|fit|downloads — read-only admin
 * surface over the L1 model-lifecycle bridge (PLAN-honkbox-model-lifecycle
 * section 4/L1). Mirrors honkbox-status.ts: same `admin.system` guard,
 * endpoint and cached-probe seams, and an explicit unavailable state at
 * HTTP 200 — never a 500, never fake-empty success. The bridge reads stay
 * GET-only; the only writes are the cycle-3 download create/cancel proxies.
 *
 * Cycle 2b/3/4 proxies (via the honkbox catalog/download clients): remote
 * catalog search/detail reads gated on advertised `model_catalog_search`
 * sources, managed-download create gated on an advertised implemented
 * provider plus the dryRun flag (token_env name only, never a raw token),
 * and cancel gated on the advertised cancel flag with upstream
 * 204/404/409 passed through. Progress stays the honkbox poll contract
 * (no SSE); a poll-observed `done` triggers one provider rescan per
 * download id (cycle 4, see observeDoneDownloads).
 *
 * Bridge `detail` strings are never forwarded (a transport error can embed
 * the endpoint URL) and `data` passes through a route-layer scrub dropping
 * URL/path/credential-shaped keys, since the bridge returns parsed `unknown`.
 */
import { Elysia, type Static, t, } from "elysia";
import { scanAllProviders, } from "../../admin/provider-health";
import {
  getHonkboxCapabilities,
  type HonkboxCapabilities,
  type HonkboxProbeResult,
} from "../../integrations/honkbox/capabilities";
import { createHonkboxCatalogSearchBridge, } from "../../integrations/honkbox/catalog-search";
import {
  createHonkboxDownloadClient,
  HONKBOX_DOWNLOAD_KINDS,
} from "../../integrations/honkbox/downloads";
import { type HonkboxEndpoint, resolveHonkboxEndpoint, } from "../../integrations/honkbox/endpoint";
import {
  createHonkboxModelLifecycleBridge,
  type HonkboxModelLifecycleBridge,
  type HonkboxModelOperation,
  type HonkboxModelReadOperation,
  type HonkboxModelReadResult,
} from "../../integrations/honkbox/model-lifecycle";
import {
  AdminHonkboxCatalogSearchQuery,
  AdminHonkboxDownloadCreateBody,
  AdminHonkboxProvenanceRefreshBody,
  ErrorResponse,
} from "../../validation/schemas";
import { jsonResponse, withPermissionAuth, } from "../http-utils";
import type { AdminRouteOpts, } from "./types";

import type { PermissionGuardCtx, } from "../http-utils/auth-narrowing";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 446
// Cohesive honkbox admin surface: lifecycle reads and catalog/download proxies
// share the scrubbed view types and one plugin registration; a route split is
// tracked as a follow-up.
/**
 * GET /api/v1/admin/honkbox/models|catalog|fit|downloads — read-only admin
 * surface over the L1 model-lifecycle bridge (PLAN-honkbox-model-lifecycle
 * endpoint and cached-probe seams, and an explicit unavailable state at
 * HTTP 200 — never a 500, never fake-empty success. The bridge reads stay
 * GET-only; the only writes are the cycle-3 download create/cancel proxies.
 *
 * Cycle 2b/3/4 proxies (via the honkbox catalog/download clients): remote
 * catalog search/detail reads gated on advertised `model_catalog_search`
 * sources, managed-download create gated on an advertised implemented
 * and cancel gated on the advertised cancel flag with upstream
 * 204/404/409 passed through. Progress stays the honkbox poll contract
 * (no SSE); a poll-observed `done` triggers one provider rescan per
 * download id (cycle 4, see observeDoneDownloads).
 *
 * Bridge `detail` strings are never forwarded (a transport error can embed
 * the endpoint URL) and `data` passes through a route-layer scrub dropping
 * URL/path/credential-shaped keys, since the bridge returns parsed `unknown`.
 */

/** Auth fields populated by the global derive; tests inject the same shape. */
type Ctx = PermissionGuardCtx;

/** Route params for the two per-item reads; absent on the list reads. */
type ParamCtx = Ctx & { readonly params?: Readonly<Record<string, string>> };

/** Query for the catalog-search read. */
type SearchCtx = Ctx & {
  readonly query?: {
    readonly q?: string;
    readonly source?: string;
    readonly limit?: number | string;
  };
};

/** Create-download body, as validated by {@link AdminHonkboxDownloadCreateBody}. */
type HonkboxDownloadCreateBody = Static<typeof AdminHonkboxDownloadCreateBody>;

/** Body-carrying context for the download-create proxy. */
type CreateCtx = Ctx & { readonly body?: HonkboxDownloadCreateBody };

/** Verify body: confined repo-relative path under one managed kind. */
const AdminHonkboxDownloadVerifyBody = t.Object({
  kind: t.Union(HONKBOX_DOWNLOAD_KINDS.map((kind,) => t.Literal(kind,)),),
  path: t.String({ minLength: 1, maxLength: 1024, },),
},);

/** Body-carrying context for the download-verify proxy. */
type VerifyCtx = Ctx & { readonly body?: Static<typeof AdminHonkboxDownloadVerifyBody> };

/** Operations this route file serves: bridge reads plus route-local proxies. */
type HonkboxRouteOperation =
  | HonkboxModelReadOperation
  | "catalogSearch"
  | "catalogDetail"
  | "downloadCreate"
  | "downloadCancel"
  | "downloadVerify"
  | "refreshModels"
  | "deleteModel"
  | "unloadModel"
  | "refreshProvenance";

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
  /** Transport seam for the route-local search/create/cancel proxy. Omitted means global fetch. */
  readonly fetchFn?: typeof fetch;
  /**
   * Cycle-4 rescan seam, fired once per download id when a poll-observed
   * download reaches `done`. Omitted means the existing provider scan.
   */
  readonly onDownloadDone?: (downloadId: string,) => void | Promise<void>;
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
  readonly operation: HonkboxRouteOperation;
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
    t.Literal("catalogSearch",),
    t.Literal("catalogDetail",),
    t.Literal("downloadCreate",),
    t.Literal("downloadCancel",),
    t.Literal("downloadVerify",),
    t.Literal("refreshModels",),
    t.Literal("deleteModel",),
    t.Literal("unloadModel",),
    t.Literal("refreshProvenance",),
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
  operation: HonkboxRouteOperation,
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
  operation: HonkboxModelOperation,
  run: (bridge: HonkboxModelLifecycleBridge,) => Promise<HonkboxModelReadResult>,
): Promise<HonkboxModelReadView> {
  const loaded = await loadTarget(opts,);
  if (!loaded.ok) {
    return failedRead(operation, "unavailable", null, loaded.probeReason,);
  }

  const { endpoint, capabilities, probeReason, } = loaded.target;

  const bridge = (opts.createBridge ?? ((target, caps,) =>
    createHonkboxModelLifecycleBridge({
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      capabilities: caps,
      ...(opts.fetchFn ? { fetchFn: opts.fetchFn, } : {}),
    },)))(endpoint, capabilities,);

  const result = await run(bridge,);
  if (!result.ok) {
    return failedRead(operation, result.reason, result.httpStatus ?? null, probeReason,);
  }

  const data = scrub(result.data,);
  observeDoneDownloads(opts, operation, data,);
  return {
    operation,
    ok: true,
    state: "ok",
    httpStatus: null,
    probeReason,
    data,
  };
}

/** Run one read through the admin.system guard; the view rides as JSON. */
async function handleRead(
  ctx: ParamCtx,
  opts: HonkboxModelsRouteOpts,
  operation: HonkboxModelOperation,
  run: (bridge: HonkboxModelLifecycleBridge, param: string,) => Promise<HonkboxModelReadResult>,
): Promise<Response> {
  const paramKey = operation === "modelFit" || operation === "deleteModel" || operation === "unloadModel"
    ? "slug"
    : operation === "download"
    ? "id"
    : "";

  const param = paramKey ? (ctx.params?.[paramKey] ?? "") : "";
  const result = await withPermissionAuth(
    ctx,
    "admin.system",
    () => readModelOp(opts, operation, (bridge,) => run(bridge, param,),),
  );

  return result instanceof Response ? result : jsonResponse(result,);
}

/** Resolved endpoint plus probed capabilities for one read/proxy operation. */
interface HonkboxRouteTarget {
  readonly endpoint: HonkboxEndpoint;
  readonly capabilities: HonkboxCapabilities | undefined;
  readonly probeReason: string | null;
}

/** Load outcome: a usable target, or the reason none exists. */
type HonkboxTargetLoad =
  | { readonly ok: true; readonly target: HonkboxRouteTarget }
  | { readonly ok: false; readonly probeReason: string };

/**
 * Resolve the endpoint and probe capabilities, failing closed to a reason
 * code. A failed probe still yields a target (capabilities undefined, so
 * capability gates fail closed) with the probe reason attached.
 * @param opts - route options with optional test seams
 * @returns the load outcome
 */
async function loadTarget(opts: HonkboxModelsRouteOpts,): Promise<HonkboxTargetLoad> {
  let endpoint: HonkboxEndpoint | undefined;
  try {
    endpoint = await (opts.resolveEndpoint ?? (() => resolveHonkboxEndpoint(opts,)))();
  } catch {
    return { ok: false, probeReason: "config-unavailable", };
  }

  if (!endpoint?.baseUrl?.trim()) {
    return { ok: false, probeReason: "not-configured", };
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

  return { ok: true, target: { endpoint, capabilities, probeReason, }, };
}

/** Normalize the bridge payload into download rows for done observation.
 * Accepts either the `{ downloads: [...] }` wrapper or a direct array, since
 * the upstream list shape is not normalized by the read bridge.
 */
function downloadRows(
  data: unknown,
  operation: HonkboxModelReadOperation,
): unknown[] {
  if (operation === "download") { return [data,]; }
  if (Array.isArray(data,)) { return data; }
  if (data !== null && typeof data === "object") {
    const wrapped = (data as { downloads?: unknown }).downloads;
    if (Array.isArray(wrapped,)) { return wrapped; }
  }

  return [];
}

/** Download ids already rescanned after a poll-observed `done`. */
// ponytail: in-memory seen-set lost on restart (one extra rescan per done download after a restart); persist it only if rescan cost ever matters.
const rescannedDoneDownloads = new Set<string>();

/**
 * Cycle 4: when a poll-observed download reaches `done`, trigger the rescan
 * once per download id. The default rescan is the existing all-provider scan
 * (provider-health has no single-provider entrypoint yet); the trigger is
 * fire-and-forget so polling never waits on it.
 * @param opts - route options with the optional rescan seam
 * @param operation - bridge read that produced the payload
 * @param data - scrubbed payload from the bridge
 */
function observeDoneDownloads(
  opts: HonkboxModelsRouteOpts,
  operation: HonkboxModelOperation,
  data: unknown,
): void {
  if (operation !== "downloads" && operation !== "download") { return; }
  const rows = downloadRows(data, operation,);

  for (const row of rows) {
    if (row === null || typeof row !== "object") { continue; }
    const { id, state, } = row as { id?: unknown; state?: unknown };
    if (state !== "done" || typeof id !== "string" || !id || rescannedDoneDownloads.has(id,)) { continue; }
    rescannedDoneDownloads.add(id,);
    const trigger = opts.onDownloadDone ?? (async () => {
      await scanAllProviders(opts.database,);
    });

    void Promise.resolve(trigger(id,),).catch(() => undefined);
  }
}

/** Structural failure shape shared by the catalog and download clients. */
interface HonkboxClientFailureLike {
  readonly ok: false;
  readonly reason: Exclude<HonkboxModelReadState, "ok">;
  readonly httpStatus?: number;
}

/** Structural success shape shared by the catalog and download clients. */
interface HonkboxClientSuccessLike {
  readonly ok: true;
  readonly data: unknown;
}

/** Either client outcome, mapped onto the route view by outcomeView. */
type HonkboxClientOutcome = HonkboxClientSuccessLike | HonkboxClientFailureLike;

/**
 * Map a client outcome onto the sanitized view. Client `detail` strings are
 * never forwarded (they can embed endpoint URLs); the typed reason and the
 * upstream HTTP status ride along instead.
 * @param operation - the route operation that was attempted
 * @param probeReason - probe/config reason code from target loading
 * @param outcome - the client result
 * @returns the sanitized projection
 */
function outcomeView(
  operation: HonkboxRouteOperation,
  probeReason: string | null,
  outcome: HonkboxClientOutcome,
): HonkboxModelReadView {
  if (!outcome.ok) {
    return failedRead(operation, outcome.reason, outcome.httpStatus ?? null, probeReason,);
  }

  return { operation, ok: true, state: "ok", httpStatus: null, probeReason, data: scrub(outcome.data,), };
}

/**
 * Build the catalog-search bridge for one loaded target.
 * @param opts - route options with the optional fetch seam
 * @param target - resolved endpoint plus probed capabilities
 * @returns the gated catalog bridge
 */
function catalogBridgeFor(opts: HonkboxModelsRouteOpts, target: HonkboxRouteTarget,) {
  return createHonkboxCatalogSearchBridge({
    baseUrl: target.endpoint.baseUrl,
    apiKey: target.endpoint.apiKey,
    capabilities: target.capabilities,
    ...(opts.fetchFn ? { fetchFn: opts.fetchFn, } : {}),
  },);
}

/**
 * Build the managed-download client for one loaded target.
 * @param opts - route options with the optional fetch seam
 * @param target - resolved endpoint plus probed capabilities
 * @returns the gated download client
 */
function downloadClientFor(opts: HonkboxModelsRouteOpts, target: HonkboxRouteTarget,) {
  return createHonkboxDownloadClient({
    baseUrl: target.endpoint.baseUrl,
    apiKey: target.endpoint.apiKey,
    capabilities: target.capabilities,
    ...(opts.fetchFn ? { fetchFn: opts.fetchFn, } : {}),
  },);
}

/** Run one proxy operation through the admin.system guard; the view rides as JSON. */
async function handleProxy(
  ctx: Ctx,
  run: () => Promise<HonkboxModelReadView>,
): Promise<Response> {
  const result = await withPermissionAuth(ctx, "admin.system", run,);
  return result instanceof Response ? result : jsonResponse(result,);
}

/** GET proxy: remote catalog search, gated on the advertised search sources. */
async function handleCatalogSearch(ctx: SearchCtx, opts: HonkboxModelsRouteOpts,): Promise<Response> {
  return handleProxy(ctx, async () => {
    const loaded = await loadTarget(opts,);
    if (!loaded.ok) { return failedRead("catalogSearch", "unavailable", null, loaded.probeReason,); }
    const bridge = catalogBridgeFor(opts, loaded.target,);
    const outcome = await bridge.searchCatalog(ctx.query?.q ?? "", {
      source: ctx.query?.source,
      limit: ctx.query?.limit !== undefined ? Number(ctx.query.limit,) : undefined,
    },);

    return outcomeView("catalogSearch", loaded.target.probeReason, outcome,);
  },);
}

/** GET proxy: one remote catalog model; the id rides the wildcard (`owner/name`). */
async function handleCatalogDetail(ctx: ParamCtx, opts: HonkboxModelsRouteOpts,): Promise<Response> {
  return handleProxy(ctx, async () => {
    const loaded = await loadTarget(opts,);
    if (!loaded.ok) { return failedRead("catalogDetail", "unavailable", null, loaded.probeReason,); }
    const bridge = catalogBridgeFor(opts, loaded.target,);
    const outcome = await bridge.getCatalogModel(ctx.params?.source ?? "", ctx.params?.["*"] ?? "",);

    return outcomeView("catalogDetail", loaded.target.probeReason, outcome,);
  },);
}

/** POST proxy: create one managed download, gated on advertised implemented providers. */
async function handleDownloadCreate(ctx: CreateCtx, opts: HonkboxModelsRouteOpts,): Promise<Response> {
  return handleProxy(ctx, async () => {
    const body = ctx.body;
    if (!body) {
      return failedRead("downloadCreate", "unavailable", null, "invalid-body",);
    }

    const loaded = await loadTarget(opts,);
    if (!loaded.ok) { return failedRead("downloadCreate", "unavailable", null, loaded.probeReason,); }
    const client = downloadClientFor(opts, loaded.target,);
    const outcome = await client.createDownload({ ...body, },);

    return outcomeView("downloadCreate", loaded.target.probeReason, outcome,);
  },);
}

/** POST proxy: verify one managed download file (re-hash); result path is scrubbed. */
async function handleDownloadVerify(ctx: VerifyCtx, opts: HonkboxModelsRouteOpts,): Promise<Response> {
  return handleProxy(ctx, async () => {
    const body = ctx.body;
    if (!body) {
      return failedRead("downloadVerify", "unavailable", null, "invalid-body",);
    }

    const loaded = await loadTarget(opts,);
    if (!loaded.ok) { return failedRead("downloadVerify", "unavailable", null, loaded.probeReason,); }
    const client = downloadClientFor(opts, loaded.target,);
    const outcome = await client.verifyDownload({ kind: body.kind, path: body.path, },);

    return outcomeView("downloadVerify", loaded.target.probeReason, outcome,);
  },);
}

/** DELETE proxy: cancel one managed download; upstream status passes through. */
async function handleDownloadCancel(ctx: ParamCtx, opts: HonkboxModelsRouteOpts,): Promise<Response> {
  const id = ctx.params?.id ?? "";
  const result = await withPermissionAuth(ctx, "admin.system", async () => {
    const loaded = await loadTarget(opts,);
    if (!loaded.ok) {
      return { status: 400, view: failedRead("downloadCancel", "unavailable", null, loaded.probeReason,), };
    }

    const client = downloadClientFor(opts, loaded.target,);
    const outcome = await client.cancelDownload(id,);
    if (outcome.ok) { return { status: 204, view: null, }; }

    return {
      status: outcome.reason === "unavailable" ? 400 : (outcome.httpStatus ?? 502),
      view: failedRead("downloadCancel", outcome.reason, outcome.httpStatus ?? null, loaded.target.probeReason,),
    };
  },);

  if (result instanceof Response) { return result; }
  if (result.view === null) { return new Response(null, { status: result.status, },); }
  return jsonResponse(result.view, result.status as Parameters<typeof jsonResponse>[1],);
}

const READ_RESPONSE = { 200: HonkboxModelReadResponse, 403: ErrorResponse, };

/**
 * Honkbox model-lifecycle admin plugin (L1 reads plus cycle 2b/3/4 proxies).
 * @param opts - shared admin options plus optional test seams
 * @param prefix - mount prefix; the v1 surface passes "/api/v1"
 * @returns the Elysia plugin
 */
export function honkboxModelsRoutes(opts: HonkboxModelsRouteOpts, prefix = "/api/v1",) {
  return new Elysia({ name: "admin-honkbox-models", },)
    .get(
      `${prefix}/admin/honkbox/models`,
      (ctx,) => handleRead(ctx, opts, "models", (bridge,) => bridge.listModels(),),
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
      (ctx,) => handleRead(ctx, opts, "catalog", (bridge,) => bridge.listCatalog(),),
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
      (ctx,) => handleRead(ctx, opts, "fit", (bridge,) => bridge.getFit(),),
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
      (ctx,) => handleRead(ctx, opts, "modelFit", (bridge, slug,) => bridge.getModelFit(slug,),),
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
      (ctx,) => handleRead(ctx, opts, "downloads", (bridge,) => bridge.listDownloads(),),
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
      (ctx,) => handleRead(ctx, opts, "download", (bridge, id,) => bridge.getDownload(id,),),
      {
        detail: {
          summary: "Read one honkbox download job",
          description: "Read-only L1 bridge read; gated on advertised download providers.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/model-catalog/search`,
      (ctx,) => handleCatalogSearch(ctx, opts,),
      {
        detail: {
          summary: "Search the honkbox remote model catalog",
          description:
            "Cycle 2b proxy read; gated on advertised model_catalog_search sources. Unavailable is reported in-band.",
          tags: ["Admin", "Integrations",],
        },
        query: AdminHonkboxCatalogSearchQuery,
        response: READ_RESPONSE,
      },
    )
    .get(
      `${prefix}/admin/honkbox/model-catalog/:source/*`,
      (ctx,) => handleCatalogDetail(ctx, opts,),
      {
        detail: {
          summary: "Read one honkbox remote catalog model",
          description:
            "Cycle 2b proxy read; the model id (owner/name) rides the wildcard segment. Gated on advertised sources.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .post(
      `${prefix}/admin/honkbox/downloads`,
      (ctx,) => handleDownloadCreate(ctx, opts,),
      {
        detail: {
          summary: "Create a honkbox managed download",
          description:
            "Cycle 3 proxy write; gated on an advertised implemented provider (and the dryRun flag for dry-run plans). tokenEnv is a name only. Progress is polled via the GET download reads; no SSE.",
          tags: ["Admin", "Integrations",],
        },
        body: AdminHonkboxDownloadCreateBody,
        response: READ_RESPONSE,
      },
    )
    .post(
      `${prefix}/admin/honkbox/downloads/verify`,
      (ctx,) => handleDownloadVerify(ctx, opts,),
      {
        detail: {
          summary: "Verify one honkbox managed download file",
          description:
            "Cycle 3 proxy read; re-hashes one confined managed path upstream. The verdict path is scrubbed from the response.",
          tags: ["Admin", "Integrations",],
        },
        body: AdminHonkboxDownloadVerifyBody,
        response: READ_RESPONSE,
      },
    )
    .delete(
      `${prefix}/admin/honkbox/downloads/:id`,
      (ctx,) => handleDownloadCancel(ctx, opts,),
      {
        detail: {
          summary: "Cancel a honkbox managed download",
          description:
            "Cycle 3 proxy write; gated on the advertised cancel flag. Upstream 204/404/409 statuses pass through.",
          tags: ["Admin", "Integrations",],
        },
        response: {
          204: t.Void(),
          400: HonkboxModelReadResponse,
          403: ErrorResponse,
          404: HonkboxModelReadResponse,
          409: HonkboxModelReadResponse,
          502: HonkboxModelReadResponse,
        },
      },
    )
    .post(
      `${prefix}/admin/honkbox/models/refresh`,
      (ctx,) => handleRead(ctx as unknown as ParamCtx, opts, "refreshModels", (bridge,) => bridge.refreshModels(),),
      {
        detail: {
          summary: "Re-scan the honkbox model registry",
          description:
            "Lifecycle mutator; gated on the advertised model_lifecycle refresh flag. Idempotent re-scan returning the fresh catalog.",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .delete(
      `${prefix}/admin/honkbox/models/:slug`,
      (ctx,) =>
        handleRead(ctx as unknown as ParamCtx, opts, "deleteModel", (bridge, slug,) => bridge.deleteModel(slug,),),
      {
        detail: {
          summary: "Delete one honkbox model",
          description:
            "Lifecycle mutator; gated on the advertised delete flag. Permanent upstream removal - a resident/busy model is refused (409 in-band).",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .post(
      `${prefix}/admin/honkbox/models/:slug/unload`,
      (ctx,) =>
        handleRead(ctx as unknown as ParamCtx, opts, "unloadModel", (bridge, slug,) => bridge.unloadModel(slug,),),
      {
        detail: {
          summary: "Unload one resident honkbox model",
          description:
            "Lifecycle mutator; gated on the advertised unload flag. A pinned or leased model is refused (409 in-band).",
          tags: ["Admin", "Integrations",],
        },
        response: READ_RESPONSE,
      },
    )
    .post(
      `${prefix}/admin/honkbox/catalog/provenance/refresh`,
      (ctx,) =>
        handleRead(
          ctx as unknown as ParamCtx,
          opts,
          "refreshProvenance",
          (bridge,) => bridge.refreshProvenance(ctx.body ?? undefined,),
        ),
      {
        detail: {
          summary: "Refresh honkbox model provenance metadata",
          description:
            "Lifecycle mutator; gated on the advertised refresh flag. Bounded remote identity lookup by verified local hash; slugs omitted means every entry.",
          tags: ["Admin", "Integrations",],
        },
        body: AdminHonkboxProvenanceRefreshBody,
        response: READ_RESPONSE,
      },
    );
}
