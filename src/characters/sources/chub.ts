// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/characters/sources/chub.ts
//
// Chub (api.chub.ai) character source: anonymous-first search + CCv2 PNG
// card download from avatars.charhub.io, behind ProviderRateLimiter and
// safeFetch. Hosts are pinned constants; remoteId is validated to exactly
// two path segments so a hostile id cannot escape the avatar host prefix.

import { asNumber, asRecord, safeFetch, safeJsonStringify, } from "../../utils";
import type { LorebookData, } from "../spec";
import { assertValidLorebookRemoteId, LOREBOOK_API_BASE, toLorebookData, toSourceLorebook, } from "./chub-lorebook";
import { AVATAR_BASE, normalizeQuery, toSourceCharacter, } from "./chub-search";
import { httpError, PNG_MAGIC, readCapped, TIMEOUT_MS, } from "./http";
import { ProviderRateLimiter, } from "./rate-limiter";
import type {
  CharacterSource,
  LorebookSource,
  SourceHealth,
  SourcePage,
  SourceSearchQuery,
} from "./types";

export interface ChubSourceOptions {
  limiter?: ProviderRateLimiter;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

const SEARCH_URL = "https://api.chub.ai/search";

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

export class ChubSource implements CharacterSource, LorebookSource {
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
   * Search Chub lorebooks (namespace=lorebooks).
   * @throws {Error} HTTP failure carrying `status`.
   */
  async searchLorebooks(query: SourceSearchQuery,): Promise<SourcePage> {
    const normalized = normalizeQuery(query,);
    const keyJson = safeJsonStringify(normalized,);
    const cacheKey = `chub:lorebook-search:${keyJson.ok ? keyJson.value : "?"}`;
    const cached = this.#limiter.cacheGet<SourcePage>(cacheKey,);
    if (cached !== undefined) { return cached; }
    const params = new URLSearchParams();
    params.set("search", normalized.q ?? "",);
    params.set("first", String(normalized.pageSize,),);
    params.set("page", String(normalized.page,),);
    params.set("namespace", "lorebooks",);
    params.set("nsfw", normalized.nsfw ? "true" : "false",);
    if (normalized.tags.length > 0) { params.set("topics", normalized.tags.join(",",),); }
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
      const payload = asRecord(data?.data,) ?? data;
      const nodes = Array.isArray(payload?.nodes,) ? payload.nodes : undefined;
      if (payload === undefined || nodes === undefined) {
        throw new Error("unexpected chub search response shape",);
      }

      const items = nodes.flatMap((node,) => {
        const record = asRecord(node,);
        const item = record === undefined ? undefined : toSourceLorebook(record,);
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
   * Download a Chub lorebook as normalised LorebookData.
   * @throws {Error} status 400 invalid remoteId; status 502 malformed payload; HTTP failure carrying `status`.
   */
  async downloadLorebook(remoteId: string,): Promise<LorebookData> {
    const [creator = "", slug = "",] = assertValidLorebookRemoteId(remoteId,);
    const url = `${LOREBOOK_API_BASE}/${encodeURIComponent(creator,)}/${encodeURIComponent(slug,)}?full=true`;
    return this.#limiter.execute(async (): Promise<LorebookData> => {
      const result = await safeFetch<unknown>(url, {
        timeout: TIMEOUT_MS,
        handle401: false,
        fetchImpl: this.#fetchImpl,
        headers: this.#apiKey === undefined ? undefined : { samwise: this.#apiKey, },
      },);

      if (!result.ok) {
        throw result.status === undefined
          ? result.error
          : httpError(result.error.message, result.status, result.headers,);
      }

      return toLorebookData(result.data,);
    },);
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

      const bytes = await readCapped(result.data, remoteId, "chub",);
      const isPng = PNG_MAGIC.every((byte, index,) => bytes[index] === byte);
      if (!isPng) { throw new Error(`chub download for ${remoteId} is not a PNG card`,); }
      return bytes;
    },);
  }
}
