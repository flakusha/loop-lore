// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 340

/**
 * Provider usage/quota discovery (best-effort, never a blocker).
 *
 * Fetchers run ONLY where the instance's own inference credential is
 * documented to suffice (OpenRouter `/api/v1/key`, DeepL `/v2/usage`) —
 * no admin keys are probed in this lane. Every fetcher resolves to a
 * snapshot or null (unknown); failures, timeouts, and missing
 * credentials never throw into the generation path, and credentials
 * are never logged or serialized into snapshots.
 *
 * Snapshots feed the pool prognosis in `pool.ts` as an additional
 * never-blocker signal: a known-exhausted snapshot drops a candidate
 * before ranking exactly like the D5 cap prognosis, an absent
 * snapshot changes nothing.
 */
import type { Config, } from "../../config/schema";
import { getChildLogger, } from "../../logger";
import { fetchProviderUsage, } from "./usage-fetchers";
import { asNum, headerGet, type HeaderSource, parseResetAt, } from "./usage-parsers";

export { fetchProviderUsage, };

/** How a snapshot was obtained. */
export type UsageSnapshotSource = "openrouter-key" | "deepl-usage" | "rate-limit-headers";

/**
 * One discovered usage/quota reading. Every measurement field is
 * optional: absent = the source did not state it (unknown-neutral,
 * never a block). For DeepL the token fields carry CHARACTER counts.
 */
export interface ProviderUsageSnapshot {
  /** Registry provider/instance name this reading belongs to. */
  provider: string;
  /** Discovery mechanism that produced this reading. */
  source: UsageSnapshotSource;
  /** Epoch ms when the reading was fetched. */
  fetchedAt: number;
  /** Tokens (DeepL: characters) used, when stated. */
  tokensUsed?: number;
  /** Tokens (DeepL: characters) remaining, when stated. */
  tokensRemaining?: number;
  /** Spend in USD, when stated. */
  spendUsd?: number;
  /** USD limit for the current window, when stated. */
  limitUsd?: number;
  /** USD remaining in the current window, when stated. */
  remainingUsd?: number;
  /** ISO timestamp when the window resets, when stated. */
  resetAt?: string;
}

/** Injected fetch seam (defaults to the global fetch). */
export type UsageFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; signal: AbortSignal },
) => Promise<Response>;

/** Optional seams for {@link fetchProviderUsage} / cache refresh. */
export interface UsageDiscoveryDeps {
  /** Fetch implementation; defaults to global fetch. */
  fetchFn?: UsageFetch;
  /** Per-request timeout in ms; defaults to the instance timeout. */
  timeoutMs?: number;
}

/** Default cache TTL: a snapshot older than this is refetched on refresh. */
export const USAGE_SNAPSHOT_TTL_MS = 60_000;
/**
 * Extract a tokens-remaining snapshot from a provider response's
 * rate-limit headers (OpenAI/Groq `x-ratelimit-*` and Anthropic
 * `anthropic-ratelimit-*` shapes). Pure helper for response seams
 * that already hold headers; returns null when no remaining-tokens
 * header is present.
 * @param provider - registry provider/instance name
 * @param headers - fetch Headers or a plain header record
 * @param now - epoch ms stamped as fetchedAt (and numeric-reset base)
 * @returns the snapshot, or null when no remaining header is present
 */
export function snapshotFromRateLimitHeaders(
  provider: string,
  headers: HeaderSource,
  now: number = Date.now(),
): ProviderUsageSnapshot | null {
  const remaining = asNum(
    headerGet(headers, "anthropic-ratelimit-tokens-remaining",) ??
      headerGet(headers, "x-ratelimit-remaining-tokens",),
  );

  if (remaining === undefined) { return null; }
  const resetAt = parseResetAt(
    headerGet(headers, "anthropic-ratelimit-tokens-reset",) ??
      headerGet(headers, "x-ratelimit-reset-tokens",),
    now,
  );

  return {
    provider,
    source: "rate-limit-headers",
    fetchedAt: now,
    tokensRemaining: remaining,
    ...(resetAt !== undefined ? { resetAt, } : {}),
  };
}

interface CacheEntry {
  snapshot: ProviderUsageSnapshot;
  expiresAt: number;
}

/**
 * In-memory per-instance snapshot cache. `peek` is synchronous and
 * returns the last good reading even past TTL (stale beats absent);
 * `refresh` refetches only past TTL and keeps the stale reading on
 * fetch failure. Absent stays absent — never a block.
 */
export class UsageDiscoveryCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<ProviderUsageSnapshot | null>>();
  private readonly failedAt = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly clock: () => number;

  /**
   * @param opts - TTL and clock seams; defaults 60s / wall clock
   */
  constructor(opts: { ttlMs?: number; clock?: () => number } = {},) {
    this.ttlMs = opts.ttlMs ?? USAGE_SNAPSHOT_TTL_MS;
    this.clock = opts.clock ?? (() => Date.now());
  }

  /**
   * Latest known snapshot for one instance (fresh or stale), or null
   * when nothing was ever recorded.
   * @param provider - registry provider/instance name
   * @returns the cached snapshot, or null
   */
  peek(provider: string,): ProviderUsageSnapshot | null {
    return this.entries.get(provider,)?.snapshot ?? null;
  }

  /**
   * Freshness-checked peek: snapshot only while inside its TTL window,
   * else null (absent or stale — use {@link peek} for stale-on-error reads).
   * @param provider - registry provider/instance name
   * @returns the fresh snapshot, or null
   */
  peekFresh(provider: string,): ProviderUsageSnapshot | null {
    const entry = this.entries.get(provider,);

    return entry && this.clock() < entry.expiresAt ? entry.snapshot : null;
  }

  /**
   * Store a snapshot (e.g. harvested from response headers) with a
   * fresh TTL window.
   * @param snapshot - the reading to cache under its provider key
   */
  record(snapshot: ProviderUsageSnapshot,): void {
    this.entries.set(snapshot.provider, { snapshot, expiresAt: this.clock() + this.ttlMs, },);
  }

  /**
   * Refresh one instance: returns the cached snapshot while fresh,
   * otherwise fetches and caches; on fetch failure returns the stale
   * cached snapshot, or null when none exists. Never throws.
   * @param provider - registry provider/instance name
   * @param opts - server config (credentials/base URLs) + fetch/timeout seams
   * @returns the best known snapshot, or null when unknown
   */
  async refresh(
    provider: string,
    opts: { cfg?: Config; deps?: UsageDiscoveryDeps } = {},
  ): Promise<ProviderUsageSnapshot | null> {
    const cached = this.entries.get(provider,);
    if (cached && this.clock() < cached.expiresAt) { return cached.snapshot; }
    const pending = this.inflight.get(provider,);
    if (pending) { return await pending; }
    const failedAt = this.failedAt.get(provider,);
    if (failedAt !== undefined && this.clock() - failedAt < this.ttlMs) {
      return cached?.snapshot ?? null;
    }

    const promise = this.fetchAndCache(provider, { ...opts, stale: cached?.snapshot ?? null, },);
    this.inflight.set(provider, promise,);
    try {
      return await promise;
    } finally {
      if (this.inflight.get(provider,) === promise) { this.inflight.delete(provider,); }
    }
  }

  /**
   * Fire-and-forget population for the dispatch hot path: when no fresh
   * snapshot exists, start (or join) a refresh without returning its
   * promise — generation latency never pays the fetch, and concurrent
   * callers share one in-flight request. Refresh never throws, so the
   * floating promise cannot reject unhandled.
   * @param provider - registry provider/instance name
   * @param opts - server config + fetch/timeout seams, as in {@link refresh}
   */
  refreshInBackground(
    provider: string,
    opts: { cfg?: Config; deps?: UsageDiscoveryDeps } = {},
  ): void {
    if (this.peekFresh(provider,) !== null) { return; }
    void this.refresh(provider, opts,).catch((error: unknown,) => {
      getChildLogger("usage-discovery",)?.debug("Background usage refresh failed", {
        provider,
        error: String(error,),
      },);
    },);
  }

  private async fetchAndCache(
    provider: string,
    opts: { cfg?: Config; deps?: UsageDiscoveryDeps; stale: ProviderUsageSnapshot | null },
  ): Promise<ProviderUsageSnapshot | null> {
    const fetched = await fetchProviderUsage(provider, opts.cfg, opts.deps ?? {},);
    if (fetched !== null) {
      this.failedAt.delete(provider,);
      this.record(fetched,);
      return fetched;
    }

    this.failedAt.set(provider, this.clock(),);

    return opts.stale;
  }
}

/** Process-wide discovery cache consulted by the routing pool. */
export const sharedUsageDiscovery = new UsageDiscoveryCache();
