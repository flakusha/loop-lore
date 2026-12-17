// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/characters/sources/charavault.ts
//
// CharaVault (charavault.net) character source: anonymous-first search +
// PNG card download, behind ProviderRateLimiter and safeFetch. Shape
// verified from the open-source clients in
// .tmp/research/char-source-hosts-p3-audit-1217.md (SillyTavern-Character-
// Library PR #18 and DJLegends1011/sigma-charavault): GET /api/cards and
// GET /api/cards/download/<folder>/<file>. Hosts are pinned constants;
// remoteId is validated to one or two safe path segments (folder/file,
// as upstream stores them) so a hostile id cannot escape the host prefix.

import { asNumber, asRecord, asString, safeFetch, safeJsonStringify, } from "../../utils";
import { parseExpiryMs, toDate, } from "../../utils/date";
import { ProviderRateLimiter, } from "./rate-limiter";
import type {
  CharacterSource,
  SourceCharacter,
  SourceHealth,
  SourcePage,
  SourceSearchQuery,
} from "./types";

export interface CharaVaultSourceOptions {
  limiter?: ProviderRateLimiter;
  /** Optional bearer token (upstream app-password session token), sent as Authorization: Bearer. */
  accessToken?: string;
  fetchImpl?: typeof fetch;
}

const API_BASE = "https://charavault.net/api";
const CDN_BASE = "https://charavault.net";
const TIMEOUT_MS = 15_000;
const MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,];
// Upstream rejects non-browser User-Agents (403); both verified clients send
// a browser UA + Referer. No TLS impersonation, cookies, or proxy evasion.
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const SORTS: Record<string, true> = {
  most_downloaded: true,
  top_rated: true,
  newest: true,
  oldest: true,
  name_asc: true,
  name_desc: true,
  creator_asc: true,
  token_count_desc: true,
  token_count_asc: true,
  most_commented: true,
};

interface StatusError extends Error {
  status?: number;
  retryAfterMs?: number;
}

interface NormalizedQuery {
  q?: string;
  page: number;
  pageSize: number;
  nsfw: boolean;
  tags: string[];
  excludeTags: string[];
  sort?: string;
}

/** Parse a Retry-After header (delta-seconds or HTTP-date) into milliseconds. */
function retryAfterMsFrom(headers: Headers | undefined,): number | undefined {
  const raw = headers?.get?.("retry-after",);
  if (!raw) { return undefined; }
  const seconds = Number(raw,);
  if (Number.isFinite(seconds,) && seconds >= 0) { return Math.round(seconds * 1000,); }
  const at = parseExpiryMs(raw,);

  return at === null ? undefined : Math.max(0, at - Date.now(),);
}

// Duplicated from chub.ts: it exports no shared helper and this lane must
// not edit chub.ts. Extract to a shared module if a third source appears.
/** Error carrying status/retryAfterMs so ProviderRateLimiter can classify it. */
function httpError(message: string, status: number | undefined, headers: Headers | undefined,): StatusError {
  const error = new Error(message,) as StatusError;
  if (status !== undefined) { error.status = status; }
  const retryAfterMs = retryAfterMsFrom(headers,);
  if (retryAfterMs !== undefined) { error.retryAfterMs = retryAfterMs; }
  return error;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number,): number {
  if (value === undefined || !Number.isFinite(value,)) { return fallback; }
  return Math.min(max, Math.max(min, Math.floor(value,),),);
}

function normalizeQuery(query: SourceSearchQuery,): NormalizedQuery {
  return {
    q: query.q?.trim() ? query.q : undefined,
    page: clampInt(query.page, 1, 1, Number.MAX_SAFE_INTEGER,),
    pageSize: clampInt(query.pageSize, 24, 1, 48,),
    nsfw: query.nsfw ?? false,
    tags: [...(query.tags ?? []),],
    excludeTags: [...(query.excludeTags ?? []),],
    sort: query.sort,
  };
}

/** One upstream path segment: non-empty, no traversal, separators, or NUL. */
function validSegment(raw: string,): string | undefined {
  const segment = raw.trim();
  if (
    !segment ||
    segment.length > 255 ||
    segment === "." ||
    segment === ".." ||
    segment.includes("..",) ||
    /[\\/\0]/.test(segment,)
  ) {
    return undefined;
  }

  return segment;
}

/**
 * Parse `folder/file` (or bare `file`, which upstream defaults to folder
 * `cards`) into validated segments, or undefined when malformed.
 */
function validSegments(remoteId: string,): [string, string,] | undefined {
  if (
    typeof remoteId !== "string" || remoteId.startsWith("/",) || remoteId.includes("\\",) || remoteId.includes("\0",)
  ) {
    return undefined;
  }

  const segments = remoteId.split("/",).map((segment,) => validSegment(segment,));
  if (segments.length === 1 && segments[0] !== undefined) { return ["cards", segments[0],]; }
  if (segments.length === 2 && segments[0] !== undefined && segments[1] !== undefined) {
    return [segments[0], segments[1],];
  }

  return undefined;
}

/**
 * Validate a remoteId to upstream `folder/file` segments.
 * @throws {Error} status 400 when remoteId is not one or two safe segments.
 */
function assertValidRemoteId(remoteId: string,): [string, string,] {
  const segments = validSegments(remoteId,);
  if (segments === undefined) {
    throw httpError(`invalid charavault remoteId: ${remoteId}`, 400, undefined,);
  }

  return segments;
}

function thumbUrl(folder: string, file: string,): string {
  return `${CDN_BASE}/cards/thumb/${encodeURIComponent(folder,)}/${encodeURIComponent(file,)}`;
}

function updatedAtOf(node: Record<string, unknown>,): string | undefined {
  const text = asString(node.indexed_at,);
  if (text !== undefined) { return text; }
  const epoch = asNumber(node.indexed_at,);

  return epoch === undefined ? undefined : toDate(epoch,).toISOString();
}

function toSourceCharacter(node: Record<string, unknown>,): SourceCharacter | undefined {
  const file = asString(node.file,);
  if (file === undefined) { return undefined; }
  const folder = asString(node.folder,) ?? "cards";
  const segments = validSegments(`${folder}/${file}`,);
  if (segments === undefined) { return undefined; }
  const [validFolder, validFile,] = segments;
  const remoteId = `${validFolder}/${validFile}`;
  const tags = Array.isArray(node.tags,)
    ? node.tags.filter((tag,): tag is string => typeof tag === "string")
    : [];

  return {
    provider: "charavault",
    remoteId,
    name: asString(node.name,) ?? validFile,
    creator: asString(node.creator,),
    description: asString(node.description_preview,)?.slice(0, 500,),
    tags,
    nsfw: node.nsfw === true || asNumber(node.nsfw,) === 1,
    avatarUrl: thumbUrl(validFolder, validFile,),
    downloads: asNumber(node.download_count,),
    updatedAt: updatedAtOf(node,),
  };
}

/** Read a streamed response body under a hard byte cap; cancels past the cap. */
async function readCapped(response: Response, source: string,): Promise<Buffer> {
  const declared = Number(response.headers?.get?.("content-length",),);
  if (Number.isFinite(declared,) && declared > MAX_DOWNLOAD_BYTES) {
    throw new Error(`charavault download from ${source} exceeds ${MAX_DOWNLOAD_BYTES} bytes`,);
  }

  const body = response.body as ReadableStream<Uint8Array> | null;
  if (body === null || typeof body.getReader !== "function") {
    const bytes = Buffer.from(await response.arrayBuffer(),);
    if (bytes.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error(`charavault download from ${source} exceeds ${MAX_DOWNLOAD_BYTES} bytes`,);
    }

    return bytes;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value, } = await reader.read();
    if (done) { break; }
    total += value.byteLength;
    if (total > MAX_DOWNLOAD_BYTES) {
      await reader.cancel();
      throw new Error(`charavault download from ${source} exceeds ${MAX_DOWNLOAD_BYTES} bytes`,);
    }

    chunks.push(value,);
  }

  return Buffer.concat(chunks.map((chunk,) => Buffer.from(chunk,)), total,);
}

export class CharaVaultSource implements CharacterSource {
  readonly id = "charavault";
  readonly hosts: readonly string[] = ["charavault.net",];

  readonly #limiter: ProviderRateLimiter;
  readonly #accessToken: string | undefined;
  readonly #fetchImpl: typeof fetch | undefined;
  #needsKey = false;

  constructor(options: CharaVaultSourceOptions = {},) {
    this.#limiter = options.limiter ?? new ProviderRateLimiter();
    this.#accessToken = options.accessToken;
    this.#fetchImpl = options.fetchImpl;
  }

  health(): SourceHealth {
    return this.#needsKey ? "needs_key" : this.#limiter.health();
  }

  #headers(accept: string,): Record<string, string> {
    return {
      "User-Agent": USER_AGENT,
      Referer: `${CDN_BASE}/`,
      Accept: accept,
      ...(this.#accessToken === undefined ? {} : { Authorization: `Bearer ${this.#accessToken}`, }),
    };
  }

  /**
   * Public thumbnail URL for `folder/file`, or undefined for malformed ids.
   * @param remoteId - The remote character id (`folder/file`).
   * @returns The thumbnail URL, or undefined when the id is malformed.
   */
  avatarUrl(remoteId: string,): string | undefined {
    const segments = validSegments(remoteId,);

    return segments === undefined ? undefined : thumbUrl(segments[0], segments[1],);
  }

  /**
   * Search CharaVault cards. Cached 5 min via the limiter; misses run
   * through the limiter queue so 429/503/403 classification applies.
   * NSFW semantics follow the verified clients: `nsfw=false` filters to
   * SFW-only, while nsfw=true omits the param (SFW+NSFW together).
   * @throws {Error} HTTP failure carrying `status` (and `retryAfterMs` when hinted); 401 also flips health to needs_key.
   */
  async search(query: SourceSearchQuery,): Promise<SourcePage> {
    const normalized = normalizeQuery(query,);
    const keyJson = safeJsonStringify(normalized,);
    const cacheKey = `charavault:search:${keyJson.ok ? keyJson.value : "?"}`;
    const cached = this.#limiter.cacheGet<SourcePage>(cacheKey,);
    if (cached !== undefined) { return cached; }

    const params = new URLSearchParams();
    if (normalized.q !== undefined) { params.set("q", normalized.q,); }
    if (normalized.tags.length > 0) { params.set("tags", normalized.tags.join(",",),); }
    if (normalized.excludeTags.length > 0) { params.set("exclude_tags", normalized.excludeTags.join(",",),); }
    if (!normalized.nsfw) { params.set("nsfw", "false",); }
    if (normalized.sort !== undefined && SORTS[normalized.sort] === true) { params.set("sort", normalized.sort,); }
    params.set("limit", String(normalized.pageSize,),);
    params.set("offset", String((normalized.page - 1) * normalized.pageSize,),);

    const page = await this.#limiter.execute(async (): Promise<SourcePage> => {
      const result = await safeFetch<unknown>(`${API_BASE}/cards?${params.toString()}`, {
        timeout: TIMEOUT_MS,
        handle401: false,
        fetchImpl: this.#fetchImpl,
        headers: this.#headers("application/json",),
      },);

      if (!result.ok) {
        if (result.status === 401) { this.#needsKey = true; }
        throw result.status === undefined
          ? result.error
          : httpError(result.error.message, result.status, result.headers,);
      }

      const payload = asRecord(result.data,);
      const results = Array.isArray(payload?.results,) ? payload.results : undefined;
      if (payload === undefined || results === undefined) {
        throw new Error("unexpected charavault search response shape",);
      }

      const items = results.flatMap((row,) => {
        const record = asRecord(row,);
        const item = record === undefined ? undefined : toSourceCharacter(record,);
        return item === undefined ? [] : [item,];
      },);

      return {
        items,
        total: asNumber(payload.total,) ?? items.length,
        page: normalized.page,
        pageSize: normalized.pageSize,
      };
    },);

    this.#needsKey = false;
    this.#limiter.cacheSet(cacheKey, page,);
    return page;
  }

  /**
   * Download the PNG card for `folder/file`, capped at 16 MB (mirrors chub).
   * Anonymous reads work for public cards; a 401 surfaces as a status error.
   * @throws {Error} status 400 invalid remoteId; HTTP failure (carrying `status`), oversize body, or non-PNG payload.
   */
  async download(remoteId: string,): Promise<Buffer> {
    const [folder, file,] = assertValidRemoteId(remoteId,);
    const url = `${API_BASE}/cards/download/${encodeURIComponent(folder,)}/${encodeURIComponent(file,)}`;
    return this.#limiter.execute(async (): Promise<Buffer> => {
      const result = await safeFetch<Response>(url, {
        stream: true,
        handle401: false,
        fetchImpl: this.#fetchImpl,
        signal: AbortSignal.timeout(TIMEOUT_MS,),
        headers: this.#headers("image/png,image/*,*/*;q=0.8",),
      },);

      if (!result.ok) {
        throw result.status === undefined
          ? result.error
          : httpError(result.error.message, result.status, result.headers,);
      }

      const bytes = await readCapped(result.data, remoteId,);
      const isPng = PNG_MAGIC.every((byte, index,) => bytes[index] === byte);
      if (!isPng) { throw new Error(`charavault download for ${remoteId} is not a PNG card`,); }

      return bytes;
    },);
  }
}
