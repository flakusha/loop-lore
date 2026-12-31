// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/characters/sources/rate-limiter.ts
//
// Per-provider rate limiting for remote character-source calls: serialized
// execution, a small token bucket, a minimum inter-call interval, bounded
// retry/backoff on 429/503, circuit-break after exhausted retries, and a hard
// block on 403. Also carries a short-TTL in-memory response cache.
//
// ponytail: state is in-memory and per-instance — limits are not shared across
// processes. Upgrade path: move bucket/circuit/cache counters to a shared store
// (e.g. Redis or the DB) when multiple server instances call the same provider.

/** Injectable clock/sleep/random so tests can drive a fake clock. */
export interface RateLimiterOptions {
  now?: () => number;
  sleep?: (ms: number,) => Promise<void>;
  random?: () => number;
}

/** Thrown when the provider stays rate-limited after all retries (or while the circuit-break is active). */
export class SourceRateLimitedError extends Error {
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number,) {
    super(`source rate limited; retry after ${retryAfterMs}ms`,);
    this.name = "SourceRateLimitedError";
    this.retryAfterMs = retryAfterMs;
  }
}

/** Thrown when the provider blocks us (403), and by execute() while the block is active. */
export class SourceBlockedError extends Error {
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number,) {
    super(`source blocked; retry after ${retryAfterMs}ms`,);
    this.name = "SourceBlockedError";
    this.retryAfterMs = retryAfterMs;
  }
}

const BURST = 2;
const TOKEN_MS = 10_000; // 6 tokens/min sustained
const MIN_INTERVAL_MS = 1_500;
const JITTER_MS = 800; // interval is 1500..2300ms: always >= MIN_INTERVAL_MS
const MAX_ATTEMPTS = 3;
const RETRY_CAP_MS = 300_000;
const CIRCUIT_BREAK_MS = 5 * 60_000;
const BLOCK_MS = 15 * 60_000;
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX_ENTRIES = 256;
const BACKOFF_MS = [2_000, 4_000, 8_000,];

function numericProp(error: unknown, key: string,): number | undefined {
  if (typeof error !== "object" || error === null) { return undefined; }
  const value: unknown = Reflect.get(error, key,);
  return typeof value === "number" && Number.isFinite(value,) ? value : undefined;
}

export class ProviderRateLimiter {
  readonly #now: () => number;
  readonly #sleep: (ms: number,) => Promise<void>;
  readonly #random: () => number;
  #tail: Promise<void> = Promise.resolve();
  #tokens = BURST;
  #lastRefillAt: number;
  #lastCallAt: number | null = null;
  #circuitUntil = 0;
  #blockedUntil = 0;
  readonly #cache = new Map<string, { value: unknown; expiresAt: number }>();

  constructor(options?: RateLimiterOptions,) {
    this.#now = options?.now ?? Date.now;
    this.#sleep = options?.sleep ?? ((ms,) => {
      const { promise, resolve, } = Promise.withResolvers<void>();
      setTimeout(resolve, ms,);
      return promise;
    });

    this.#random = options?.random ?? Math.random;
    this.#lastRefillAt = this.#now();
  }

  health(): "ok" | "rate_limited" | "blocked" {
    const t = this.#now();
    if (t < this.#blockedUntil) { return "blocked"; }
    if (t < this.#circuitUntil) { return "rate_limited"; }
    this.#refill(t,);
    return this.#tokens < 1 ? "rate_limited" : "ok";
  }

  /** Milliseconds until a new upstream call could proceed; 0 when healthy. */
  retryAfterMs(): number {
    const t = this.#now();
    if (t < this.#blockedUntil) { return this.#blockedUntil - t; }
    this.#refill(t,);
    const bucketWait = this.#tokens >= 1 ? 0 : Math.ceil((1 - this.#tokens) * TOKEN_MS,);
    return Math.max(0, this.#circuitUntil - t, bucketWait,);
  }

  cacheGet<T,>(key: string,): T | undefined {
    const entry = this.#cache.get(key,);
    if (entry === undefined) { return undefined; }
    const now = this.#now();
    if (now >= entry.expiresAt) {
      this.#cache.delete(key,);
      return undefined;
    }

    return entry.value as T;
  }

  cacheSet<T,>(key: string, value: T,): void {
    const now = this.#now();
    for (const [k, entry,] of this.#cache) {
      if (now >= entry.expiresAt) { this.#cache.delete(k,); }
    }

    while (this.#cache.size >= CACHE_MAX_ENTRIES && this.#cache.size > 0) {
      const oldestKey = this.#cache.keys().next().value;
      if (oldestKey === undefined) { break; }
      this.#cache.delete(oldestKey,);
    }

    this.#cache.set(key, { value, expiresAt: now + CACHE_TTL_MS, },);
  }

  /**
   * Serialize `fn` through the queue and run it under the rate budget.
   * Retries 429/503 up to 3 total attempts honouring `retryAfterMs`.
   * @throws {SourceRateLimitedError} retries exhausted (5-min circuit-break) or circuit active
   * @throws {SourceBlockedError} provider returned 403 (15-min block) or block active
   */
  async execute<T,>(fn: () => Promise<T>,): Promise<T> {
    const prev = this.#tail;
    const { promise, resolve, } = Promise.withResolvers<void>();
    this.#tail = promise;
    await prev;
    try {
      return await this.#run(fn,);
    } finally {
      resolve();
    }
  }

  async #run<T,>(fn: () => Promise<T>,): Promise<T> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      await this.#acquire();
      try {
        return await fn();
      } catch (error) {
        const status = numericProp(error, "status",);
        if (status === 403) {
          this.#blockedUntil = this.#now() + BLOCK_MS;
          throw new SourceBlockedError(BLOCK_MS,);
        }

        if (status === 429 || status === 503) {
          if (attempt < MAX_ATTEMPTS - 1) {
            const hinted = numericProp(error, "retryAfterMs",);
            const backoff = hinted !== undefined && hinted >= 0
              ? Math.min(hinted, RETRY_CAP_MS,)
              : BACKOFF_MS[attempt] ?? 8_000;

            await this.#sleep(backoff,);
            continue;
          }

          this.#circuitUntil = this.#now() + CIRCUIT_BREAK_MS;
          throw new SourceRateLimitedError(CIRCUIT_BREAK_MS,);
        }

        throw error;
      }
    }

    // Unreachable: the final attempt either returns or throws above.
    throw new SourceRateLimitedError(this.retryAfterMs(),);
  }

  /** Wait out block/circuit, token bucket, and minimum inter-call interval; then spend one token. */
  async #acquire(): Promise<void> {
    const interval = MIN_INTERVAL_MS + this.#random() * JITTER_MS;
    for (;;) {
      const t = this.#now();
      if (t < this.#blockedUntil) { throw new SourceBlockedError(this.#blockedUntil - t,); }
      if (t < this.#circuitUntil) { throw new SourceRateLimitedError(this.#circuitUntil - t,); }
      this.#refill(t,);
      let wait = 0;
      if (this.#tokens < 1) { wait = Math.max(wait, Math.ceil((1 - this.#tokens) * TOKEN_MS,),); }
      if (this.#lastCallAt !== null) {
        wait = Math.max(wait, this.#lastCallAt + interval - t,);
      }

      if (wait <= 0) {
        this.#tokens -= 1;
        this.#lastCallAt = this.#now();
        return;
      }

      await this.#sleep(wait,);
    }
  }

  #refill(t: number,): void {
    if (t <= this.#lastRefillAt) { return; }
    this.#tokens = Math.min(BURST, this.#tokens + (t - this.#lastRefillAt) / TOKEN_MS,);
    this.#lastRefillAt = t;
  }
}
