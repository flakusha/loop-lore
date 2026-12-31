// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { TtlCache, } from "../cache/ttl-cache";

/**
 * In-memory backend for the idempotency middleware.
 *
 * Process-local `Map<key, Entry>`. Lost on restart, not shared across
 * instances. Suitable for dev and single-instance prod where restart
 * resilience + horizontal scale-out are not required.
 *
 * For cross-instance / restart-resilient replay use the table backend
 * (`./idempotency-table.ts`).
 * @see TASK-middleware-global-idempotency-replay-for-re-fired-requests.md
 * @see epic-middleware-request-lifecycle.md
 */

/** Replay entry kept by the in-memory backend. */
export interface InMemoryEntry {
  status: number;
  headers: Record<string, string>;
  body: string;
  inFlight: boolean;
  startedAt: number;
  completedAt: number | null;
}

/** Metadata the table backend persists alongside the row. */
export interface IdempotencyMeta {
  method: string;
  route: string;
  userId: string | null;
}

/**
 * Backend surface — uniform across `memory` and `table`. `get()` is the
 * synchronous fast path; `getAsync()` resolves an in-flight table hydrate on
 * a miss so the first re-fire after a restart can replay. The memory backend
 * resolves its synchronous lookup directly.
 */
export interface IdempotencyBackendApi {
  /**
   * Look up an existing entry. Returns `null` for absent keys and silently
   * expires keys past their TTL so the caller treats them as fresh.
   * @param key - composite cache key (method + route + user + requestId)
   */
  get(key: string,): InMemoryEntry | null;
  /**
   * Awaited lookup for beforeHandle. Memory resolves `get()` directly; the
   * table backend waits for a hydrate before re-checking the cache.
   */
  getAsync(key: string,): Promise<InMemoryEntry | null>;
  /** Reserve an in-flight slot (returns the placeholder entry). */
  markInFlight(key: string, meta: IdempotencyMeta,): InMemoryEntry;
  /**
   * Persist a completed response for replay on subsequent same-key calls.
   * Synchronous for the memory backend; the table backend additionally
   * queues a fire-and-forget write through the async store.
   */
  recordResponse(
    key: string,
    meta: IdempotencyMeta,
    args: { status: number; headers: Record<string, string>; body: string; startedAt: number },
  ): void;
  /** Drop the in-flight slot so the next call retries the handler. */
  release(key: string, meta: IdempotencyMeta,): void;
  /** Test seam: drop every in-flight + completed entry. */
  clear(): void;
}

/** Hard cap on completed+in-flight entries per process-local fast path. */
export const IDEMPOTENCY_CACHE_MAX_ENTRIES = 512;

/** Bodies above this size are never cached (the slot is released instead). */
export const IDEMPOTENCY_MAX_CACHED_BODY_BYTES = 1024 * 1024;

/**
 * Drop completed entries past their TTL, then evict the oldest completed
 * entries while the cache is at/over the hard entry cap. In-flight entries
 * are never swept or evicted — their slots are owned by live requests.
 * Called at insert time so an idle key is bounded even if it is never read
 * again.
 * @param cache - process-local entry map
 * @param ttlMs - TTL for completed entries in ms
 */
export function sweepCache(cache: Map<string, InMemoryEntry>, ttlMs: number,): void {
  const now = Date.now();
  for (const [key, entry,] of cache) {
    if (entry.completedAt !== null && now - entry.completedAt > ttlMs) {
      cache.delete(key,);
    }
  }

  while (cache.size >= IDEMPOTENCY_CACHE_MAX_ENTRIES) {
    let oldestKey: string | null = null;
    let oldest = Number.POSITIVE_INFINITY;
    for (const [key, entry,] of cache) {
      if (!entry.inFlight && entry.completedAt !== null && entry.completedAt < oldest) {
        oldest = entry.completedAt;
        oldestKey = key;
      }
    }

    if (oldestKey === null) { break; }
    cache.delete(oldestKey,);
  }
}

/**
 * TTL-cache equivalent of {@link sweepCache} for the memory backend: drop
 * expired completed entries, then evict the oldest completed entries while
 * at the hard cap. In-flight entries carry no TTL in the cache and are
 * never evicted here. (`sweepCache` itself stays Map-based unchanged for
 * the table backend, which passes its own Map.)
 */
function sweepMemoryCache(cache: TtlCache<InMemoryEntry>,): void {
  cache.sweep();
  while (cache.size() >= IDEMPOTENCY_CACHE_MAX_ENTRIES) {
    let oldestKey: string | null = null;
    let oldest = Number.POSITIVE_INFINITY;
    for (const entry of cache.entries()) {
      if (!entry.value.inFlight && entry.value.completedAt !== null && entry.value.completedAt < oldest) {
        oldest = entry.value.completedAt;
        oldestKey = entry.key;
      }
    }

    if (oldestKey === null) { break; }
    cache.delete(oldestKey,);
  }
}

/**
 * Build a fresh memory backend bound to a TTL.
 * @param ttlMs - TTL for completed entries in ms.
 * @returns {IdempotencyBackendApi}
 */
export function createMemoryBackend(ttlMs: number,): IdempotencyBackendApi {
  // Generous TtlCache backstop bound (10000) only; sweepMemoryCache enforces
  // the operative 512-entry completed-eviction cap (IDEMPOTENCY_CACHE_MAX_ENTRIES)
  // and never evicts in-flight slots itself.
  const cache = new TtlCache<InMemoryEntry>({ maxEntries: 10_000, },);

  const get = (key: string,): InMemoryEntry | null => {
    // In-flight entries carry no TTL and never expire here; completed
    // entries expire ttlMs after completion. They are stored with
    // ttlMs + 1 (see recordResponse) because TtlCache expires at
    // `expiresAt`, matching the original `now - completedAt > ttlMs`.
    return cache.get(key,) ?? null;
  };

  return {
    get,
    async getAsync(key,) {
      return get(key,);
    },
    /**
     * @param {unknown} key
     * @returns {InMemoryEntry}
     */
    markInFlight(key,) {
      sweepMemoryCache(cache,);
      const entry: InMemoryEntry = {
        status: 0,
        headers: {},
        body: "",
        inFlight: true,
        startedAt: Date.now(),
        completedAt: null,
      };

      cache.set(key, entry,);
      return entry;
    },
    /**
     * @param {unknown} key
     * @param {unknown} _meta
     * @param {unknown} args
     * @returns {void}
     */
    recordResponse(key, _meta, args,) {
      sweepMemoryCache(cache,);
      cache.set(key, {
        status: args.status,
        headers: args.headers,
        body: args.body,
        inFlight: false,
        startedAt: args.startedAt,
        completedAt: Date.now(),
      }, ttlMs + 1,);
    },
    /**
     * @param {unknown} key
     * @returns {void}
     */
    release(key,) {
      cache.delete(key,);
    },
    /**
     * @returns {void}
     */
    clear() {
      cache.clear();
    },
  };
}
