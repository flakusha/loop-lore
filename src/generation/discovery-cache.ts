// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { TtlCache, } from "../cache/ttl-cache";

/**
 * Shared generation discovery cache.
 *
 * One bounded TTL cache backs every `/object_info`-style discovery (LoRA
 * models, sampler/scheduler enums). Discovery routes never pay for a second
 * fetch of the same snapshot, and there is no parallel cache to drift.
 * @module generation/discovery-cache
 */

/** Five minutes — the LoRA discovery TTL this cache was extracted from. */
export const DISCOVERY_TTL_MS = 5 * 60 * 1000;

const DISCOVERY_CACHE_MAX_ENTRIES = 256;
const cache = new TtlCache<unknown>({
  maxEntries: DISCOVERY_CACHE_MAX_ENTRIES,
  defaultTtlMs: DISCOVERY_TTL_MS,
},);

/** Options for {@link cachedDiscovery}. */
export interface CachedDiscoveryOptions<T,> {
  /** Cache lifetime; defaults to {@link DISCOVERY_TTL_MS}. */
  ttlMs?: number;
  /** Bypass the read, still write the fresh result. */
  forceRefresh?: boolean;
  /** Return false to skip caching (e.g. an unreachable backend). */
  shouldCache?: (value: T,) => boolean;
}

/**
 * Read through the shared cache, calling `load` on a miss.
 * @param key - Stable cache key (backend and/or base URL)
 * @param load - Discovery operation
 * @param options
 * @returns the cached or freshly discovered value
 */
export async function cachedDiscovery<T,>(
  key: string,
  load: () => Promise<T>,
  options?: CachedDiscoveryOptions<T>,
): Promise<T> {
  if (!options?.forceRefresh) {
    const hit = cache.get(key,);
    if (hit !== undefined) { return hit as T; }
  }

  const value = await load();
  if (options?.shouldCache?.(value,) ?? true) {
    cache.set(key, value, options?.ttlMs,);
  }

  return value;
}

/** Live cached values whose key starts with `prefix`. */
export function cachedValues<T,>(prefix: string,): T[] {
  const values: T[] = [];
  for (const entry of cache.entries()) {
    if (entry.key.startsWith(prefix,)) { values.push(entry.value as T,); }
  }

  return values;
}

/** Clear every entry, or only keys beginning with `prefix`. */
export function clearCachedDiscovery(prefix?: string,): void {
  if (prefix === undefined) {
    cache.clear();
    return;
  }

  for (const entry of cache.entries()) {
    if (entry.key.startsWith(prefix,)) { cache.delete(entry.key,); }
  }
}

/**
 * Cache size and soonest expiry, optionally limited to key prefixes.
 * @param prefixes - When given, only entries whose key starts with one of these
 * @returns Cache entry count and soonest expiry
 */
export function getCacheStatus(prefixes?: string[],): { entries: number; nextExpiration: number | null } {
  let entries = 0;
  let nextExpiration: number | null = null;
  for (const entry of cache.entries()) {
    if (prefixes && !prefixes.some((prefix,) => entry.key.startsWith(prefix,))) { continue; }

    entries += 1;
    if (entry.expiresAt !== null && (nextExpiration === null || entry.expiresAt < nextExpiration)) {
      nextExpiration = entry.expiresAt;
    }
  }

  return { entries, nextExpiration, };
}
