// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared in-process TTL cache.
 *
 * Lazy expiry only: no timers. Expired entries are dropped on access
 * (`get`, `size`, `entries`, `sweep`, `delete`).
 * @module cache/ttl-cache
 */

/** Options for {@link TtlCache}. */
export interface TtlCacheOptions {
  /** Entry bound; clamped to at least 1. Defaults to 1000. */
  maxEntries?: number;
  /** TTL applied when `set` passes none; unset means entries never expire. */
  defaultTtlMs?: number;
  /** Clock; defaults to `Date.now`. */
  now?: () => number;
}

/** Live entry snapshot returned by {@link TtlCache.entries}. */
export interface TtlCacheEntry<V,> {
  key: string;
  value: V;
  /** Expiry timestamp, or `null` for entries that never expire. */
  expiresAt: number | null;
}

/** Cumulative counters returned by {@link TtlCache.stats}. */
export interface TtlCacheStats {
  entries: number;
  hits: number;
  misses: number;
  evictions: number;
}

interface StoredEntry<V,> {
  value: V;
  expiresAt: number | null;
}

/**
 * Bounded map with per-entry TTL and oldest-first eviction.
 * Constructor clamps `maxEntries` to at least 1.
 */
export class TtlCache<V,> {
  private readonly map = new Map<string, StoredEntry<V>>();
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number | undefined;
  private readonly nowFn: () => number;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(opts?: TtlCacheOptions,) {
    const max = opts?.maxEntries;
    this.maxEntries = max === undefined ? 1000 : Math.max(1, Math.floor(max,),);
    this.defaultTtlMs = opts?.defaultTtlMs;
    this.nowFn = opts?.now ?? (() => Date.now());
  }

  /** Live value for `key`, or `undefined` on miss/expired (counts a miss). */
  get(key: string,): V | undefined {
    const entry = this.map.get(key,);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }

    if (this.isExpired(entry,)) {
      this.map.delete(key,);
      this.misses += 1;
      return undefined;
    }

    this.hits += 1;
    return entry.value;
  }

  /**
   * Store `value`. Re-setting a key refreshes value, expiry, and insertion
   * order. A `ttlMs` of 0 or less (after falling back to `defaultTtlMs`)
   * stores nothing already-expired, so `get` misses immediately.
   */
  set(key: string, value: V, ttlMs?: number,): void {
    const ttl = ttlMs ?? this.defaultTtlMs;
    const now = this.nowFn();
    const expiresAt = ttl === undefined ? null : now + ttl;
    this.map.delete(key,);
    if (expiresAt !== null && expiresAt <= now) { return; }

    this.map.set(key, { value, expiresAt, },);
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) { break; }

      this.map.delete(oldest,);
      this.evictions += 1;
    }
  }

  /** Remove `key`. Returns `false` when absent or already expired. */
  delete(key: string,): boolean {
    const entry = this.map.get(key,);
    if (!entry) { return false; }

    const expired = this.isExpired(entry,);
    this.map.delete(key,);
    return !expired;
  }

  /** Drop every entry. Hit/miss/eviction counters are kept. */
  clear(): void {
    this.map.clear();
  }

  /** Remove every expired entry. @returns how many were removed. */
  sweep(): number {
    const now = this.nowFn();
    let removed = 0;
    for (const [key, entry,] of this.map) {
      if (entry.expiresAt !== null && now >= entry.expiresAt) {
        this.map.delete(key,);
        removed += 1;
      }
    }

    return removed;
  }

  /** Number of live entries (expired entries are swept first). */
  size(): number {
    this.sweep();
    return this.map.size;
  }

  /** Snapshot of live entries in insertion order, expired swept first. */
  entries(): TtlCacheEntry<V>[] {
    this.sweep();
    const snapshot: TtlCacheEntry<V>[] = [];
    for (const [key, entry,] of this.map) {
      snapshot.push({ key, value: entry.value, expiresAt: entry.expiresAt, },);
    }

    return snapshot;
  }

  stats(): TtlCacheStats {
    return { entries: this.size(), hits: this.hits, misses: this.misses, evictions: this.evictions, };
  }

  private isExpired(entry: StoredEntry<V>,): boolean {
    return entry.expiresAt !== null && this.nowFn() >= entry.expiresAt;
  }
}
