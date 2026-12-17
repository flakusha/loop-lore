// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/characters/sources/chub.ts
//
// Chub (api.chub.ai) character source: anonymous-first search + CCv2 PNG
// card download from avatars.charhub.io, behind ProviderRateLimiter and
// safeFetch. Hosts are pinned constants; remoteId is validated to exactly
// two path segments so a hostile id cannot escape the avatar host prefix.

import { asNumber, asRecord, asString, safeFetch, safeJsonStringify, } from "../../utils";
import { parseExpiryMs, toDate, } from "../../utils/date";
import { ProviderRateLimiter, } from "./rate-limiter";
import type { CharacterSource, SourceCharacter, SourceHealth, SourcePage, SourceSearchQuery, } from "./types";

export interface ChubSourceOptions {
  limiter?: ProviderRateLimiter;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

const SEARCH_URL = "https://api.chub.ai/search";
const AVATAR_BASE = "https://avatars.charhub.io/avatars";
const TIMEOUT_MS = 15_000;
const MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,];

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
    q: query.q,
    page: clampInt(query.page, 1, 1, Number.MAX_SAFE_INTEGER,),
    pageSize: clampInt(query.pageSize, 24, 1, 48,),
    nsfw: query.nsfw ?? false,
    tags: [...(query.tags ?? []),],
    excludeTags: [...(query.excludeTags ?? []),],
    sort: query.sort,
  };
}

function updatedAtOf(node: Record<string, unknown>,): string | undefined {
  const text = asString(node.updated_at,) ?? asString(node.created_at,);
  if (text !== undefined) { return text; }
  const epoch = asNumber(node.updated_at,) ?? asNumber(node.created_at,);
  return epoch === undefined ? undefined : toDate(epoch,).toISOString();
}

function toSourceCharacter(node: Record<string, unknown>,): SourceCharacter | undefined {
  const remoteId = asString(node.fullPath,);
  if (remoteId === undefined) { return undefined; }
  const creator = asRecord(node.creator,);
  const tags = Array.isArray(node.topics,)
    ? node.topics.filter((tag,): tag is string => typeof tag === "string")
    : [];

  return {
    provider: "chub",
    remoteId,
    name: asString(node.name,) ?? remoteId.split("/",).pop() ?? remoteId,
    creator: asString(creator?.name,) ?? asString(node.creator,) ?? asString(node.username,),
    description: asString(node.description,)?.slice(0, 500,),
    tags,
    nsfw: !!node.nsfw,
    avatarUrl: `${AVATAR_BASE}/${remoteId}/avatar.webp`,
    downloads: asNumber(node.download_count,),
    updatedAt: updatedAtOf(node,),
  };
}

/**
 * Exactly two non-empty segments (creator/uuid), no dot segments or traversal.
 * @throws {Error} when remoteId is not exactly two safe path segments.
 */
function assertValidRemoteId(remoteId: string,): void {
  const segments = remoteId.split("/",);
  const valid = segments.length === 2 &&
    segments.every((segment,) =>
      segment.length > 0 &&
      segment !== "." &&
      segment !== ".." &&
      !segment.includes("\\",) &&
      !/\s/.test(segment,)
    );

  if (!valid) {
    const shown = safeJsonStringify(remoteId,);

    throw new Error(`invalid chub remoteId: ${shown.ok ? shown.value : "unserializable"}`,);
  }
}

/** Read a streamed response body under a hard byte cap; cancels past the cap. */
async function readCapped(response: Response, source: string,): Promise<Buffer> {
  const declared = Number(response.headers?.get?.("content-length",),);
  if (Number.isFinite(declared,) && declared > MAX_DOWNLOAD_BYTES) {
    throw new Error(`chub download from ${source} exceeds ${MAX_DOWNLOAD_BYTES} bytes`,);
  }

  const body = response.body as ReadableStream<Uint8Array> | null;
  if (body === null || typeof body.getReader !== "function") {
    const bytes = Buffer.from(await response.arrayBuffer(),);
    if (bytes.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error(`chub download from ${source} exceeds ${MAX_DOWNLOAD_BYTES} bytes`,);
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
      throw new Error(`chub download from ${source} exceeds ${MAX_DOWNLOAD_BYTES} bytes`,);
    }

    chunks.push(value,);
  }

  return Buffer.concat(chunks.map((chunk,) => Buffer.from(chunk,)), total,);
}

export class ChubSource implements CharacterSource {
  readonly id = "chub";
  readonly hosts: readonly string[] = ["api.chub.ai", "avatars.charhub.io",];

  readonly #limiter: ProviderRateLimiter;
  readonly #apiKey: string | undefined;
  readonly #fetchImpl: typeof fetch | undefined;
  #needsKey = false;

  constructor(options: ChubSourceOptions = {},) {
    this.#limiter = options.limiter ?? new ProviderRateLimiter();
    this.#apiKey = options.apiKey;
    this.#fetchImpl = options.fetchImpl;
  }

  health(): SourceHealth {
    return this.#needsKey ? "needs_key" : this.#limiter.health();
  }

  /**
   * Public avatar URL for `creator/uuid`, or undefined for malformed ids.
   * @param remoteId - The remote character id (`creator/uuid`).
   * @returns The avatar URL, or undefined when the id is malformed.
   */
  avatarUrl(remoteId: string,): string | undefined {
    try {
      assertValidRemoteId(remoteId,);
    } catch {
      return undefined;
    }

    const segments = remoteId.split("/",).map((segment,) => encodeURIComponent(segment,));
    return `${AVATAR_BASE}/${segments.join("/",)}/avatar.webp`;
  }

  /**
   * Search Chub characters. Cached 5 min via the limiter; misses run
   * through the limiter queue so 429/503/403 classification applies.
   * @throws {Error} HTTP failure carrying `status` (and `retryAfterMs` when hinted); 401 also flips health to needs_key.
   */
  async search(query: SourceSearchQuery,): Promise<SourcePage> {
    const normalized = normalizeQuery(query,);
    const keyJson = safeJsonStringify(normalized,);
    const cacheKey = `chub:search:${keyJson.ok ? keyJson.value : "?"}`;
    const cached = this.#limiter.cacheGet<SourcePage>(cacheKey,);
    if (cached !== undefined) { return cached; }

    const params = new URLSearchParams();
    params.set("search", normalized.q ?? "",);
    params.set("first", String(normalized.pageSize,),);
    params.set("page", String(normalized.page,),);
    params.set("namespace", "characters",);
    const nsfw = normalized.nsfw ? "true" : "false";
    params.set("nsfw", nsfw,);
    params.set("nsfl", nsfw,);
    params.set("nsfw_only", "false",);
    params.set("chub", "true",);
    params.set("count", "true",);
    params.set("include_forks", "true",);
    params.set("venus", "false",);
    params.set("min_tokens", "50",);
    if (normalized.tags.length > 0) { params.set("topics", normalized.tags.join(",",),); }
    if (normalized.excludeTags.length > 0) { params.set("excludetopics", normalized.excludeTags.join(",",),); }
    if (normalized.sort !== undefined && normalized.sort !== "default") { params.set("sort", normalized.sort,); }

    const page = await this.#limiter.execute(async (): Promise<SourcePage> => {
      const result = await safeFetch<unknown>(`${SEARCH_URL}?${params.toString()}`, {
        timeout: TIMEOUT_MS,
        handle401: false,
        fetchImpl: this.#fetchImpl,
        headers: this.#apiKey === undefined ? undefined : { samwise: this.#apiKey, },
      },);

      if (!result.ok) {
        if (result.status === 401) { this.#needsKey = true; }
        throw result.status === undefined
          ? result.error
          : httpError(result.error.message, result.status, result.headers,);
      }

      const data = asRecord(result.data,);
      const payload = asRecord(data?.data,);
      const nodes = Array.isArray(payload?.nodes,) ? payload.nodes : undefined;
      if (payload === undefined || nodes === undefined) {
        throw new Error("unexpected chub search response shape",);
      }

      const items = nodes.flatMap((node,) => {
        const record = asRecord(node,);
        const item = record === undefined ? undefined : toSourceCharacter(record,);
        return item === undefined ? [] : [item,];
      },);

      return {
        items,
        total: asNumber(payload.count,) ?? items.length,
        page: normalized.page,
        pageSize: normalized.pageSize,
      };
    },);

    this.#needsKey = false;
    this.#limiter.cacheSet(cacheKey, page,);
    return page;
  }

  /**
   * Download the CCv2 PNG card for `creator/uuid`, capped at 16 MB.
   * @throws {Error} invalid remoteId, HTTP failure (carrying `status`), oversize body, or non-PNG payload.
   */
  async download(remoteId: string,): Promise<Buffer> {
    assertValidRemoteId(remoteId,);
    const segments = remoteId.split("/",).map((segment,) => encodeURIComponent(segment,));
    const url = `${AVATAR_BASE}/${segments.join("/",)}/chara_card_v2.png`;
    return this.#limiter.execute(async (): Promise<Buffer> => {
      const result = await safeFetch<Response>(url, {
        stream: true,
        handle401: false,
        fetchImpl: this.#fetchImpl,
        signal: AbortSignal.timeout(TIMEOUT_MS,),
      },);

      if (!result.ok) {
        throw result.status === undefined
          ? result.error
          : httpError(result.error.message, result.status, result.headers,);
      }

      const bytes = await readCapped(result.data, remoteId,);
      const isPng = PNG_MAGIC.every((byte, index,) => bytes[index] === byte);
      if (!isPng) { throw new Error(`chub download for ${remoteId} is not a PNG card`,); }
      return bytes;
    },);
  }
}
