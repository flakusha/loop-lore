// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 400
// Cohesive single-endpoint client (/v1 catalog search+detail): wire DTOs, path
// builders, defensive parsers and the bridge share one upstream contract.

/**
 * Honkbox remote catalog search (cycle slice 2b, read-only).
 *
 * Wire shapes re-expressed from the honkbox HTTP API field lists
 * (`GET /v1/model-catalog/search`, `GET /v1/model-catalog/{source}/{id}`);
 * no honkbox code is copied. Every read is gated on the probed
 * `model_catalog_search` capability: an absent capability or a source the
 * server does not advertise answers typed `unavailable` and NO transport
 * call is issued — support is never inferred from route names.
 */

import {
  type HonkboxCapabilities,
  honkboxPathSegment,
  normalizeHonkboxBaseUrl,
} from "./capabilities";

/** Catalog search endpoint relative to the `/v1`-inclusive base URL. */
export const HONKBOX_CATALOG_SEARCH_PATH = "/model-catalog/search";

/** Catalog detail endpoint prefix relative to the `/v1`-inclusive base URL. */
export const HONKBOX_CATALOG_DETAIL_PATH = "/model-catalog";

/** Read deadline when the caller does not narrow it. */
export const DEFAULT_HONKBOX_CATALOG_READ_TIMEOUT_MS = 3_000;

/** Handoff token for `POST /v1/downloads`: typed provider coordinates of one
 * artifact. The client builds the download body from this (see downloads.ts). */
export interface HonkboxRemoteCatalogDownloadRef {
  readonly source: string;
  readonly repo: string;
  readonly file: string;
  readonly revision?: string;
}

/** One downloadable file of a remote model; absent facts stay absent. */
export interface HonkboxRemoteCatalogFile {
  readonly path: string;
  readonly sizeBytes?: number;
  readonly sha256?: string;
  readonly quant?: string;
  readonly downloadRef: HonkboxRemoteCatalogDownloadRef;
}

/** One normalized remote model entry (search list rows carry no files). */
export interface HonkboxRemoteCatalogModel {
  readonly source: string;
  readonly modelId: string;
  readonly name?: string;
  readonly kind?: string;
  readonly license?: string;
  readonly gated?: boolean;
  readonly downloads?: number;
  readonly likes?: number;
  readonly lastModified?: string;
  readonly files: readonly HonkboxRemoteCatalogFile[];
  readonly providerExtras: Readonly<Record<string, string>>;
}

/** One provider-native search page (`GET /v1/model-catalog/search`). */
export interface HonkboxCatalogSearchResponse {
  readonly source: string;
  readonly query: string;
  readonly results: readonly HonkboxRemoteCatalogModel[];
  readonly limit: number;
  readonly truncated: boolean;
}

/** Operations this bridge can perform — both are GET reads. */
export type HonkboxCatalogOperation = "catalogSearch" | "catalogDetail";

/** Shared failure shape for catalog reads. */
export interface HonkboxCatalogFailure {
  readonly ok: false;
  readonly operation: HonkboxCatalogOperation;
  readonly reason:
    | "unavailable"
    | "invalid-base-url"
    | "unreachable"
    | "http-error"
    | "malformed-response";
  readonly detail: string;
  readonly httpStatus?: number;
}

/** Search outcome; parsed failure is `malformed-response`, never a throw. */
export type HonkboxCatalogSearchResult =
  | { ok: true; operation: "catalogSearch"; data: HonkboxCatalogSearchResponse }
  | HonkboxCatalogFailure;

/** Detail outcome (`GET /v1/model-catalog/{source}/{id}` body). */
export type HonkboxCatalogDetailResult =
  | { ok: true; operation: "catalogDetail"; data: HonkboxRemoteCatalogModel }
  | HonkboxCatalogFailure;

/** Options for {@link createHonkboxCatalogSearchBridge}. */
export interface HonkboxCatalogSearchBridgeOptions {
  /** Provider base URL including `/v1` (trailing slashes tolerated). */
  readonly baseUrl: string;
  /** Bearer credential for the reads (never exposed to the browser). */
  readonly apiKey?: string;
  /** Probed capabilities; `modelCatalogSearch.sources` gates every read. */
  readonly capabilities?: Pick<HonkboxCapabilities, "modelCatalogSearch">;
  /** Transport seam for tests; defaults to the global fetch. */
  readonly fetchFn?: typeof fetch;
  /** Read deadline in ms (default {@link DEFAULT_HONKBOX_CATALOG_READ_TIMEOUT_MS}). */
  readonly timeoutMs?: number;
}

/** The catalog-search read surface. */
export interface HonkboxCatalogSearchBridge {
  /** `GET /v1/model-catalog/search?q=…` — gated on the advertised source. */
  readonly searchCatalog: (
    query: string,
    opts?: { readonly source?: string; readonly limit?: number },
  ) => Promise<HonkboxCatalogSearchResult>;
  /** `GET /v1/model-catalog/{source}/{owner}/{name}` — gated on the source. */
  readonly getCatalogModel: (
    source: string,
    id: string,
  ) => Promise<HonkboxCatalogDetailResult>;
}

/** Build the search path. The server accepts `q` (alias `query`), optional
 * `source` and `limit`; omitted source means the server default source. */
export function honkboxCatalogSearchPath(
  query: string,
  opts?: { readonly source?: string; readonly limit?: number },
): string {
  const params = new URLSearchParams({ q: query.trim(), },);
  if (opts?.source?.trim()) { params.set("source", opts.source.trim(),); }
  if (opts?.limit !== undefined && Number.isFinite(opts.limit,)) {
    params.set("limit", String(Math.trunc(opts.limit,),),);
  }

  return `${HONKBOX_CATALOG_SEARCH_PATH}?${params.toString()}`;
}

/** Build the detail path. The route is a wildcard (`{source}/{**id}`), so the
 * provider-native id keeps its `/` separators; each segment is encoded.
 * @returns the path, or undefined when source/id is blank or a dot segment */
export function honkboxCatalogDetailPath(source: string, id: string,): string | undefined {
  const sourceSegment = honkboxPathSegment(source.trim(),);
  const segments: string[] = [];
  for (const part of id.split("/",)) {
    if (!part) { continue; }
    const segment = honkboxPathSegment(part.trim(),);
    if (!segment) { return undefined; }
    segments.push(segment,);
  }

  if (!sourceSegment || segments.length === 0) { return undefined; }

  return `${HONKBOX_CATALOG_DETAIL_PATH}/${sourceSegment}/${segments.join("/",)}`;
}

/** Parse a search response body. Non-object bodies fail; entries/files
 * missing their identity fields are skipped rather than fabricated. */
export function parseHonkboxCatalogSearchResponse(
  data: unknown,
): { ok: true; data: HonkboxCatalogSearchResponse } | { ok: false; error: string } {
  const doc = asRecord(data,);
  if (!doc) { return { ok: false, error: "catalog search response is not a JSON object", }; }
  return {
    ok: true,
    data: {
      source: asString(doc.source,) ?? "",
      query: asString(doc.query,) ?? "",
      results: asRecordArray(doc.results,).flatMap((row,) => {
        const model = parseCatalogModel(row,);
        return model ? [model,] : [];
      },),
      limit: asNumber(doc.limit,),
      truncated: doc.truncated === true,
    },
  };
}

/** Parse a catalog detail body (one normalized model, files included). */
export function parseHonkboxCatalogDetail(
  data: unknown,
): { ok: true; data: HonkboxRemoteCatalogModel } | { ok: false; error: string } {
  const doc = asRecord(data,);
  if (!doc) { return { ok: false, error: "catalog detail response is not a JSON object", }; }
  const model = parseCatalogModel(doc,);
  return model
    ? { ok: true, data: model, }
    : { ok: false, error: "catalog detail response has no source/model_id", };
}

/** Parse one remote-catalog model row; undefined without source+model_id. */
function parseCatalogModel(row: Record<string, unknown>,): HonkboxRemoteCatalogModel | undefined {
  const source = asString(row.source,);
  const modelId = asString(row.model_id,);
  if (!source || !modelId) { return undefined; }
  const name = asString(row.name,);
  const kind = asString(row.kind,);
  const license = asString(row.license,);
  const lastModified = asString(row.last_modified,);
  const extras: Record<string, string> = {};
  const rawExtras = asRecord(row.provider_extras,);
  for (const [key, value,] of Object.entries(rawExtras ?? {},)) {
    const text = asString(value,);
    if (text) { extras[key] = text; }
  }

  return {
    source,
    modelId,
    ...(name ? { name, } : {}),
    ...(kind ? { kind, } : {}),
    ...(license ? { license, } : {}),
    ...(row.gated === true || row.gated === false ? { gated: row.gated, } : {}),
    ...(typeof row.downloads === "number" && Number.isFinite(row.downloads,)
      ? { downloads: row.downloads, }
      : {}),
    ...(typeof row.likes === "number" && Number.isFinite(row.likes,) ? { likes: row.likes, } : {}),
    ...(lastModified ? { lastModified, } : {}),
    files: asRecordArray(row.files,).flatMap((file,) => {
      const parsed = parseCatalogFile(file,);
      return parsed ? [parsed,] : [];
    },),
    providerExtras: extras,
  };
}

/** Parse one remote-catalog file row; undefined without path+download_ref. */
function parseCatalogFile(row: Record<string, unknown>,): HonkboxRemoteCatalogFile | undefined {
  const path = asString(row.path,);
  const ref = asRecord(row.download_ref,);
  const refSource = asString(ref?.source,);
  const repo = asString(ref?.repo,);
  const file = asString(ref?.file,);
  if (!path || !refSource || !repo || !file) { return undefined; }
  const sha256 = asString(row.sha256,);
  const quant = asString(row.quant,);
  const revision = asString(ref?.revision,);
  return {
    path,
    ...(typeof row.size_bytes === "number" && Number.isFinite(row.size_bytes,)
      ? { sizeBytes: row.size_bytes, }
      : {}),
    ...(sha256 ? { sha256, } : {}),
    ...(quant ? { quant, } : {}),
    downloadRef: {
      source: refSource,
      repo,
      file,
      ...(revision ? { revision, } : {}),
    },
  };
}

/**
 * Create the catalog-search bridge bound to one probed capability snapshot.
 * Every method never throws — gating, transport, HTTP and parse failures
 * map onto the Result unions above.
 * @param opts - endpoint, credential, probed capabilities and transport seam
 * @returns the read-only catalog bridge
 */
export function createHonkboxCatalogSearchBridge(
  opts: HonkboxCatalogSearchBridgeOptions,
): HonkboxCatalogSearchBridge {
  const base = normalizeHonkboxBaseUrl(opts.baseUrl,);
  const sources = opts.capabilities?.modelCatalogSearch?.sources ?? [];
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_HONKBOX_CATALOG_READ_TIMEOUT_MS;

  /** Gate detail for one source; undefined means advertised. */
  function gateDetail(source: string | undefined,): string | undefined {
    if (sources.length === 0) {
      return "honkbox model_catalog_search not advertised by this server";
    }

    return source !== undefined && !sources.includes(source,)
      ? `honkbox catalog source ${source} not advertised`
      : undefined;
  }

  /** Issue one gated GET and parse the JSON body with `parse`. */
  async function read<T,>(
    operation: HonkboxCatalogOperation,
    path: string,
    gate: string | undefined,
    parse: (data: unknown,) => { ok: true; data: T } | { ok: false; error: string },
  ): Promise<{ ok: true; operation: HonkboxCatalogOperation; data: T } | HonkboxCatalogFailure> {
    if (gate !== undefined) {
      return { ok: false, operation, reason: "unavailable", detail: gate, };
    }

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

    let data: unknown;
    try {
      data = await response.json();
    } catch (error) {
      return {
        ok: false,
        operation,
        reason: "malformed-response",
        detail: error instanceof Error ? error.message : String(error,),
      };
    }

    const parsed = parse(data,);
    return parsed.ok
      ? { ok: true, operation, data: parsed.data, }
      : { ok: false, operation, reason: "malformed-response", detail: parsed.error, };
  }

  return {
    searchCatalog: async (query, searchOpts,) => {
      if (!query.trim()) {
        return {
          ok: false,
          operation: "catalogSearch",
          reason: "unavailable",
          detail: "catalog search query must not be blank",
        };
      }

      const source = searchOpts?.source?.trim() || undefined;
      const result = await read(
        "catalogSearch",
        honkboxCatalogSearchPath(query, { source, limit: searchOpts?.limit, },),
        gateDetail(source,),
        parseHonkboxCatalogSearchResponse,
      );

      return result.ok && result.operation === "catalogSearch"
        ? { ok: true, operation: "catalogSearch", data: result.data, }
        : result.ok
        ? { ok: false, operation: "catalogSearch", reason: "malformed-response", detail: "unexpected catalog payload", }
        : { ...result, operation: "catalogSearch", };
    },
    getCatalogModel: async (source, id,) => {
      const detailPath = honkboxCatalogDetailPath(source, id,);
      if (!detailPath) {
        return {
          ok: false,
          operation: "catalogDetail",
          reason: "unavailable",
          detail: "catalog source and id must be non-blank, non-dot path segments",
        };
      }

      const result = await read(
        "catalogDetail",
        detailPath,
        gateDetail(source.trim(),),
        parseHonkboxCatalogDetail,
      );

      return result.ok && result.operation === "catalogDetail"
        ? { ok: true, operation: "catalogDetail", data: result.data, }
        : result.ok
        ? { ok: false, operation: "catalogDetail", reason: "malformed-response", detail: "unexpected catalog payload", }
        : { ...result, operation: "catalogDetail", };
    },
  };
}

/** @param value - unknown JSON value
 * @returns a finite number (absent/non-number is 0)
 */
function asNumber(value: unknown,): number {
  return typeof value === "number" && Number.isFinite(value,) ? value : 0;
}

/** @param value - unknown JSON value
 * @returns the string, or undefined when absent/non-string/empty */
function asString(value: unknown,): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** @param value - unknown JSON value
 * @returns an object view, or undefined for non-objects/arrays */
function asRecord(value: unknown,): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : undefined;
}

/** @param value - unknown JSON value
 * @returns an array of object views
 */
function asRecordArray(value: unknown,): Record<string, unknown>[] {
  if (!Array.isArray(value,)) { return []; }
  const out: Record<string, unknown>[] = [];
  for (const entry of value) {
    const obj = asRecord(entry,);
    if (obj) { out.push(obj,); }
  }

  return out;
}
