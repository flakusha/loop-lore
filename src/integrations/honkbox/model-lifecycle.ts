// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Honkbox model-lifecycle read-only bridge (PLAN L1, parser-side H1 landed).
 *
 * GET-style reads only: installed/curated inventory, host fit advice and
 * download-job reads, each gated per-operation on the `model_lifecycle`
 * descriptor from the capabilities probe. When the descriptor is absent
 * (older server, honkbox not yet emitting `model_lifecycle`) or the specific
 * flag is false, the operation reports `unavailable` and NO transport call
 * is issued — support is never inferred from route names. Refresh, delete,
 * unload, download create/cancel and sharing writes are deliberately absent
 * here; they are later slices (L2/L3/L4) and must never appear on this
 * surface. Catalog search/detail live on the separate gated bridge in
 * `catalog-search.ts`, and download writes on the client in
 * `downloads.ts`; neither belongs on this read-only surface.
 */

import {
  type HonkboxCapabilities,
  type HonkboxModelLifecycle,
  honkboxPathSegment,
  normalizeHonkboxBaseUrl,
} from "./capabilities";
import { HONKBOX_MODELS_PATH, } from "./models";

/** Curated catalog endpoint relative to the `/v1`-inclusive base URL. */
export const HONKBOX_CATALOG_PATH = "/catalog";

/** Host fit endpoint relative to the `/v1`-inclusive base URL. */
export const HONKBOX_MODELS_FIT_PATH = "/models/fit";

/** Download-job reads endpoint relative to the `/v1`-inclusive base URL. */
export const HONKBOX_DOWNLOADS_PATH = "/downloads";

/** Read deadline when the caller does not narrow it. */
export const DEFAULT_HONKBOX_MODEL_READ_TIMEOUT_MS = 3_000;

/** Operations this bridge can perform — every one is a GET read. */
export type HonkboxModelReadOperation =
  | "models"
  | "catalog"
  | "fit"
  | "modelFit"
  | "downloads"
  | "download";

/** Read outcome — gating, transport, HTTP and parse failures are Results. */
export type HonkboxModelReadResult =
  | { ok: true; operation: HonkboxModelReadOperation; data: unknown }
  | {
    ok: false;
    operation: HonkboxModelReadOperation;
    reason:
      | "unavailable"
      | "invalid-base-url"
      | "unreachable"
      | "http-error"
      | "malformed-response";
    detail: string;
    httpStatus?: number;
  };

/** Options for {@link createHonkboxModelLifecycleBridge}. */
export interface HonkboxModelLifecycleBridgeOptions {
  /** Provider base URL including `/v1` (trailing slashes tolerated). */
  readonly baseUrl: string;
  /** Bearer credential for the reads (never exposed to the browser). */
  readonly apiKey?: string;
  /** Probed capabilities; `modelLifecycle` and top-level `downloads` gate reads. */
  readonly capabilities?: Pick<HonkboxCapabilities, "modelLifecycle" | "downloads">;
  /** Transport seam for tests; defaults to the global fetch. */
  readonly fetchFn?: typeof fetch;
  /** Read deadline in ms (default {@link DEFAULT_HONKBOX_MODEL_READ_TIMEOUT_MS}). */
  readonly timeoutMs?: number;
}

/** The read-only bridge surface. No mutating methods exist on this type. */
export interface HonkboxModelLifecycleBridge {
  /** `GET /v1/models` — gated on the descriptor being present at all. */
  readonly listModels: () => Promise<HonkboxModelReadResult>;
  /** `GET /v1/catalog` — gated on the descriptor being present at all. */
  readonly listCatalog: () => Promise<HonkboxModelReadResult>;
  /** `GET /v1/models/fit` — gated on `modelLifecycle.fit`. */
  readonly getFit: () => Promise<HonkboxModelReadResult>;
  /** `GET /v1/models/{slug}/fit` — gated on `modelLifecycle.fit`. */
  readonly getModelFit: (slug: string,) => Promise<HonkboxModelReadResult>;
  /** `GET /v1/downloads` — gated on advertised download providers. */
  readonly listDownloads: () => Promise<HonkboxModelReadResult>;
  /** `GET /v1/downloads/{id}` — gated on advertised download providers. */
  readonly getDownload: (id: string,) => Promise<HonkboxModelReadResult>;
}

/** Build one unavailable result; gating failures never reach transport. */
async function unavailable(
  operation: HonkboxModelReadOperation,
  detail: string,
): Promise<HonkboxModelReadResult> {
  return { ok: false, operation, reason: "unavailable", detail, };
}

/**
 * Create the read-only bridge bound to one probed descriptor snapshot.
 * Every method never throws — gating, transport, HTTP and parse failures
 * map onto {@link HonkboxModelReadResult}.
 * @param opts - endpoint, credential, probed capabilities and transport seam
 * @returns the GET-only bridge
 */
export function createHonkboxModelLifecycleBridge(
  opts: HonkboxModelLifecycleBridgeOptions,
): HonkboxModelLifecycleBridge {
  const base = normalizeHonkboxBaseUrl(opts.baseUrl,);
  const lifecycle: HonkboxModelLifecycle | undefined = opts.capabilities?.modelLifecycle;
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_HONKBOX_MODEL_READ_TIMEOUT_MS;

  /** Issue one gated GET; absence of its gate answers before any transport. */
  async function read(
    operation: HonkboxModelReadOperation,
    path: string,
    gateDetail: string | undefined,
  ): Promise<HonkboxModelReadResult> {
    if (gateDetail !== undefined) { return unavailable(operation, gateDetail,); }
    if (!base) {
      return {
        ok: false,
        operation,
        reason: "invalid-base-url",
        detail: "baseUrl must not be blank",
      };
    }

    let response: Response;
    try {
      response = await fetchFn(`${base}${path}`, {
        method: "GET",
        headers: {
          accept: "application/json",
          ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}`, } : {}),
        },
        signal: AbortSignal.timeout(timeoutMs,),
      },);
    } catch (error) {
      return {
        ok: false,
        operation,
        reason: "unreachable",
        detail: error instanceof Error ? error.message : String(error,),
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        operation,
        reason: "http-error",
        detail: `honkbox answered HTTP ${String(response.status,)}`,
        httpStatus: response.status,
      };
    }

    try {
      const data: unknown = await response.json();
      return { ok: true, operation, data, };
    } catch (error) {
      return {
        ok: false,
        operation,
        reason: "malformed-response",
        detail: error instanceof Error ? error.message : String(error,),
      };
    }
  }

  const absent = lifecycle === undefined
    ? "honkbox model_lifecycle not advertised by this server"
    : undefined;

  const fitGate = lifecycle?.fit ? undefined : absent ?? "honkbox model fit not advertised";
  const topLevelDownloads = opts.capabilities?.downloads?.providers ?? [];
  const hasAdvertisedDownload = topLevelDownloads.some((provider,) =>
    provider.implemented && provider.provider.length > 0
  );

  const downloadsGate = (lifecycle?.downloads.providers.length ?? 0) > 0 || hasAdvertisedDownload
    ? undefined
    : absent ?? "honkbox model downloads not advertised";

  return {
    listModels: () => read("models", HONKBOX_MODELS_PATH, absent,),
    listCatalog: () => read("catalog", HONKBOX_CATALOG_PATH, absent,),
    getFit: () => read("fit", HONKBOX_MODELS_FIT_PATH, fitGate,),
    getModelFit: (slug,) => {
      // hint: Logic changed on both sides. Requires understanding intent of each change.
      const raw = slug.trim();
      if (!raw) { return unavailable("modelFit", "model slug must not be blank",); }
      const segment = honkboxPathSegment(raw,);
      return segment
        ? read("modelFit", `/models/${segment}/fit`, fitGate,)
        : unavailable("modelFit", "model slug must be one non-dot path segment",);
    },
    listDownloads: () => read("downloads", HONKBOX_DOWNLOADS_PATH, downloadsGate,),
    getDownload: (id,) => {
      const raw = id.trim();
      if (!raw) { return unavailable("download", "download id must not be blank",); }
      const segment = honkboxPathSegment(raw,);
      return segment
        ? read("download", `${HONKBOX_DOWNLOADS_PATH}/${segment}`, downloadsGate,)
        : unavailable("download", "download id must be one non-dot path segment",);
    },
  };
}
