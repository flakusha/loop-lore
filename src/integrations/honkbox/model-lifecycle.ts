// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Honkbox model-lifecycle bridge (PLAN L1, parser-side H1 landed).
 *
 * Inventory/fit/download reads plus the lifecycle mutators the capability
 * descriptor advertises (refresh, delete, unload, provenance refresh), each
 * gated per-operation on `model_lifecycle` from the capabilities probe. When
 * the descriptor is absent (older server) or the specific flag is false, the
 * operation reports `unavailable` and NO transport call is issued - support
 * is never inferred from route names. Sharing/export writes stay absent: no
 * bridge method invents an export path the server did not advertise. Catalog
 * search/detail live on the separate gated bridge in `catalog-search.ts`,
 * and download writes on the client in `downloads.ts`.
 */

import { safeJsonStringify, } from "../../utils";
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

/** Provenance-refresh endpoint relative to the `/v1`-inclusive base URL. */
export const HONKBOX_PROVENANCE_REFRESH_PATH = "/catalog/provenance/refresh";
/** Deadline when the caller does not narrow it. */
export const DEFAULT_HONKBOX_MODEL_READ_TIMEOUT_MS = 3_000;

/** Read operations (GET) this bridge can perform. */
export type HonkboxModelReadOperation =
  | "models"
  | "catalog"
  | "fit"
  | "modelFit"
  | "downloads"
  | "download";

/** Lifecycle mutators, each gated on its advertised flag. */
export type HonkboxModelMutationOperation =
  | "refreshModels"
  | "deleteModel"
  | "unloadModel"
  | "refreshProvenance";

/** Every operation this bridge can perform. */
export type HonkboxModelOperation = HonkboxModelReadOperation | HonkboxModelMutationOperation;
/** Bridge outcome (reads and mutators) - gating, transport, HTTP and parse
 * failures are Results. */
export type HonkboxModelReadResult =
  | { ok: true; operation: HonkboxModelOperation; data: unknown }
  | {
    ok: false;
    operation: HonkboxModelOperation;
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
  /** Bearer credential for the calls (never exposed to the browser). */
  readonly apiKey?: string;
  /** Probed capabilities; `modelLifecycle` and top-level `downloads` gate calls. */
  readonly capabilities?: Pick<HonkboxCapabilities, "modelLifecycle" | "downloads">;
  /** Transport seam for tests; defaults to the global fetch. */
  readonly fetchFn?: typeof fetch;
  /** Deadline in ms (default {@link DEFAULT_HONKBOX_MODEL_READ_TIMEOUT_MS}). */
  readonly timeoutMs?: number;
}

/** Operator request for `POST /v1/catalog/provenance/refresh`; the wire body
 * is `{ slugs?, missing_only? }`. `slugs` omitted means every catalog entry. */
export interface HonkboxProvenanceRefreshInput {
  readonly slugs?: readonly string[];
  readonly missingOnly?: boolean;
}
/** The bridge surface: GET reads plus flag-gated lifecycle mutators. */
export interface HonkboxModelLifecycleBridge {
  /** `GET /v1/models` - gated on the descriptor being present at all. */
  readonly listModels: () => Promise<HonkboxModelReadResult>;
  /** `GET /v1/catalog` - gated on the descriptor being present at all. */
  readonly listCatalog: () => Promise<HonkboxModelReadResult>;
  /** `GET /v1/models/fit` - gated on `modelLifecycle.fit`. */
  readonly getFit: () => Promise<HonkboxModelReadResult>;
  /** `GET /v1/models/{slug}/fit` - gated on `modelLifecycle.fit`. */
  readonly getModelFit: (slug: string,) => Promise<HonkboxModelReadResult>;
  /** `GET /v1/downloads` - gated on advertised download providers. */
  readonly listDownloads: () => Promise<HonkboxModelReadResult>;
  /** `GET /v1/downloads/{id}` - gated on advertised download providers. */
  readonly getDownload: (id: string,) => Promise<HonkboxModelReadResult>;
  /** `POST /v1/models/refresh` - gated on `modelLifecycle.refresh`. */
  readonly refreshModels: () => Promise<HonkboxModelReadResult>;
  /** `DELETE /v1/models/{slug}` - gated on `modelLifecycle.delete`. */
  readonly deleteModel: (slug: string,) => Promise<HonkboxModelReadResult>;
  /** `POST /v1/models/{slug}/unload` - gated on `modelLifecycle.unload`. */
  readonly unloadModel: (slug: string,) => Promise<HonkboxModelReadResult>;
  /** `POST /v1/catalog/provenance/refresh` - gated on `modelLifecycle.refresh`
   * (the registry-mutation flag; the descriptor has no provenance-specific one). */
  readonly refreshProvenance: (
    input?: HonkboxProvenanceRefreshInput,
  ) => Promise<HonkboxModelReadResult>;
}

/** Build one unavailable result; gating failures never reach transport. */
async function unavailable(
  operation: HonkboxModelOperation,
  detail: string,
): Promise<HonkboxModelReadResult> {
  return { ok: false, operation, reason: "unavailable", detail, };
}

/**
 * Create the bridge bound to one probed descriptor snapshot.
 * Every method never throws - gating, transport, HTTP and parse failures
 * map onto {@link HonkboxModelReadResult}.
 * @param opts - endpoint, credential, probed capabilities and transport seam
 * @returns the gated bridge
 */
export function createHonkboxModelLifecycleBridge(
  opts: HonkboxModelLifecycleBridgeOptions,
): HonkboxModelLifecycleBridge {
  const base = normalizeHonkboxBaseUrl(opts.baseUrl,);
  const lifecycle: HonkboxModelLifecycle | undefined = opts.capabilities?.modelLifecycle;
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_HONKBOX_MODEL_READ_TIMEOUT_MS;

  /** Issue one gated request; absence of its gate answers before any transport. */
  async function request(
    operation: HonkboxModelOperation,
    method: "GET" | "POST" | "DELETE",
    path: string,
    gateDetail: string | undefined,
    body?: unknown,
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

    const serialized = body === undefined ? undefined : safeJsonStringify(body,);
    if (serialized !== undefined && !serialized.ok) {
      return unavailable(operation, "request body is not serializable",);
    }

    let response: Response;
    try {
      response = await fetchFn(`${base}${path}`, {
        method,
        headers: {
          accept: "application/json",
          ...(serialized !== undefined ? { "content-type": "application/json", } : {}),
          ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}`, } : {}),
        },
        ...(serialized !== undefined ? { body: serialized.value, } : {}),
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

    // 204/empty bodies are a successful mutation with nothing to report.
    if (response.status === 204) { return { ok: true, operation, data: null, }; }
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
  const refreshGate = lifecycle?.refresh
    ? undefined
    : absent ?? "honkbox model refresh not advertised";

  const deleteGate = lifecycle?.delete ? undefined : absent ?? "honkbox model delete not advertised";
  const unloadGate = lifecycle?.unload ? undefined : absent ?? "honkbox model unload not advertised";
  const topLevelDownloads = opts.capabilities?.downloads?.providers ?? [];
  const hasAdvertisedDownload = topLevelDownloads.some((provider,) =>
    provider.implemented && provider.provider.length > 0
  );

  const downloadsGate = (lifecycle?.downloads.providers.length ?? 0) > 0 || hasAdvertisedDownload
    ? undefined
    : absent ?? "honkbox model downloads not advertised";

  return {
    listModels: () => request("models", "GET", HONKBOX_MODELS_PATH, absent,),
    listCatalog: () => request("catalog", "GET", HONKBOX_CATALOG_PATH, absent,),
    getFit: () => request("fit", "GET", HONKBOX_MODELS_FIT_PATH, fitGate,),
    getModelFit: (slug,) => {
      const raw = slug.trim();
      if (!raw) { return unavailable("modelFit", "model slug must not be blank",); }
      const segment = honkboxPathSegment(raw,);
      return segment
        ? request("modelFit", "GET", `/models/${segment}/fit`, fitGate,)
        : unavailable("modelFit", "model slug must be one non-dot path segment",);
    },
    listDownloads: () => request("downloads", "GET", HONKBOX_DOWNLOADS_PATH, downloadsGate,),
    getDownload: (id,) => {
      const raw = id.trim();
      if (!raw) { return unavailable("download", "download id must not be blank",); }
      const segment = honkboxPathSegment(raw,);
      return segment
        ? request("download", "GET", `${HONKBOX_DOWNLOADS_PATH}/${segment}`, downloadsGate,)
        : unavailable("download", "download id must be one non-dot path segment",);
    },
    refreshModels: () => request("refreshModels", "POST", `${HONKBOX_MODELS_PATH}/refresh`, refreshGate,),
    deleteModel: (slug,) => {
      const segment = honkboxPathSegment(slug.trim(),);
      return segment
        ? request("deleteModel", "DELETE", `${HONKBOX_MODELS_PATH}/${segment}`, deleteGate,)
        : unavailable("deleteModel", "model slug must be one non-dot path segment",);
    },
    unloadModel: (slug,) => {
      const segment = honkboxPathSegment(slug.trim(),);
      return segment
        ? request("unloadModel", "POST", `${HONKBOX_MODELS_PATH}/${segment}/unload`, unloadGate,)
        : unavailable("unloadModel", "model slug must be one non-dot path segment",);
    },
    refreshProvenance: (input = {},) => {
      const slugs = (input.slugs ?? [])
        .map((entry,) => entry.trim())
        .filter((entry,) => entry.length > 0);

      return request("refreshProvenance", "POST", HONKBOX_PROVENANCE_REFRESH_PATH, refreshGate, {
        ...(slugs.length > 0 ? { slugs, } : {}),
        ...(input.missingOnly !== undefined ? { missing_only: input.missingOnly, } : {}),
      },);
    },
  };
}
