// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 265

// src/llm/resource-manager.ts — per-provider scheduling.
//
// Combines a priority queue with a per-provider concurrency limiter so
// that:
//   1. When a slot is free, the highest-priority waiting request runs.
//   2. When the slot pool is full, requests sit in priority order.
//   3. Cancellation marks the request rejected; the drain skips
//      cancelled entries instead of consuming a slot for them.
//
// The executor is injected so the resource manager doesn't depend on the
// provider registry. Wiring this into the existing `callWithFailover`
// happens at the route/service call site.
//
// ponytail: in-process, no persistence, no fairness across processes.
// Add DB-backed queue + cross-instance coordination when restart-survival
// or multi-node scheduling matters.

import { ConcurrencyLimiter, } from "./concurrency-limiter";
import { createInternalHandle, } from "./internal-handle";
import type { InternalHandle, } from "./internal-handle";
import { PriorityQueue, } from "./priority-queue";
import { DEFAULT_RUN_TIMEOUT_MS, } from "./resource-manager-types";
import type {
  QueueEntry,
  ResourceManagerOptions,
  ScheduledRequest,
  ScheduleHandle,
} from "./resource-manager-types";
import { RunningHandles, } from "./running-handles";
export { DEFAULT_RUN_TIMEOUT_MS, PriorityLevel, } from "./resource-manager-types";
export type {
  Priority,
  PriorityLevel as PriorityLevelT,
  ResourceManagerOptions,
  ScheduledRequest,
  ScheduleHandle,
  ScheduleState,
} from "./resource-manager-types";

/**
 * Per-provider scheduler: priority queue + concurrency limiter.
 */
export class ResourceManager {
  private readonly defaultMax: number;
  private readonly providerMax: Record<string, number>;
  /** Deadline for one provider run; a hung backend cannot pin the slot. */
  private readonly runTimeoutMs: number;
  private readonly limiters = new Map<string, ConcurrencyLimiter>();
  private readonly queues = new Map<string, PriorityQueue<QueueEntry>>();
  /** Per-provider in-flight drain promise (idempotency guard). */
  private readonly drains = new Map<string, Promise<void>>();
  /** Live request ids (queued + running); used for duplicate-id detection. */
  private readonly liveIds = new Set<string>();
  /** Dispatched (acquiring or running) handles, for cancel/forgetProvider. */
  private readonly running = new RunningHandles();
  /** Providers with a forgetProvider drain in progress; submit refuses. */
  private readonly forgetting = new Set<string>();

  constructor(opts: ResourceManagerOptions = {},) {
    this.defaultMax = opts.defaultMax ?? 4;
    this.providerMax = opts.providerMax ?? {};
    this.runTimeoutMs = Math.max(1, opts.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS,);
  }

  /**
   * Number of requests currently in flight across all providers.
   * @returns the in-flight request count
   */
  get inFlight(): number {
    let n = 0;
    for (const lim of this.limiters.values()) { n += lim.inUse; }
    return n;
  }

  /**
   * Concurrency ceiling for one provider (the global max unless overridden).
   * @param provider Provider key.
   * @returns The ceiling used by that provider limiter.
   */
  capacityFor(provider: string,): number {
    return this.providerMax[provider] ?? this.defaultMax;
  }

  /**
   * Submit a request. Resolves once the executor finishes.
   * @param req - scheduled request (duplicate ids rejected)
   * @returns the schedule handle
   * @throws when a live request already uses the id
   */
  submit<T,>(req: ScheduledRequest<T>,): ScheduleHandle<T> {
    if (this.liveIds.has(req.id,)) {
      throw new Error(`ResourceManager: duplicate id ${req.id}`,);
    }

    if (this.forgetting.has(req.provider,)) {
      throw new Error(`ResourceManager: provider ${req.provider} is being forgotten`,);
    }

    this.liveIds.add(req.id,);
    const handle = createInternalHandle<T>(req,);
    handle.onSettled = () => {
      this.liveIds.delete(req.id,);
    };

    const queue = this.queueFor(req.provider,);
    queue.push({ key: req.priority, handle: handle as InternalHandle<unknown>, },);
    this.kickDrain(req.provider,);
    return handle;
  }

  /**
   * Cancel a queued or in-flight request by id.
   * @param id - request id
   * @param reason - cancellation reason
   * @returns `true` when the request was found and not already cancelled
   */
  cancel(id: string, reason?: string,): boolean {
    for (const queue of this.queues.values()) {
      for (const entry of queue) {
        if (entry.handle.id === id) {
          if (entry.handle.isCancelled()) { return false; }
          entry.handle.cancel(reason ?? "cancelled",);
          return true;
        }
      }
    }

    return this.running.cancelById(id, reason ?? "cancelled",);
  }

  /**
   * Abort all queued + dispatched requests for a provider and wait for the
   * in-flight runs to unwind before dropping the provider's state.
   * @param provider
   * @returns resolves once in-flight runs have drained and state is dropped
   */
  async forgetProvider(provider: string,): Promise<void> {
    if (this.forgetting.has(provider,)) {
      // Concurrent forget waits on the same drain and returns without re-deleting state.
      await this.running.drain(provider,);
      return;
    }

    this.forgetting.add(provider,);
    try {
      const queue = this.queues.get(provider,);
      if (queue) {
        for (const entry of queue) {
          entry.handle.cancel("forgotten provider",);
        }
      }

      this.running.cancelAll(provider, "forgotten provider",);
      // ponytail: a never-settling req.run() keeps this drain pending forever (runTimeoutMs frees only the slot); add a bounded drain deadline only by changing the forget contract — operator decision.
      await this.running.drain(provider,);
      this.queues.delete(provider,);
      this.limiters.delete(provider,);
      this.clearDrain(provider, this.drains.get(provider,),);
      this.running.drop(provider,);
    } finally {
      this.forgetting.delete(provider,);
    }
  }

  /**
   * @param {string} provider
   * @returns {PriorityQueue<QueueEntry>}
   */
  private queueFor(provider: string,): PriorityQueue<QueueEntry> {
    let q = this.queues.get(provider,);
    if (!q) {
      q = new PriorityQueue<QueueEntry>({ compare: (a, b,) => a.key - b.key, },);
      this.queues.set(provider, q,);
    }

    return q;
  }

  /**
   * @param {string} provider
   * @returns {ConcurrencyLimiter}
   */
  private limiterFor(provider: string,): ConcurrencyLimiter {
    let lim = this.limiters.get(provider,);
    if (!lim) {
      const max = this.providerMax[provider] ?? this.defaultMax;
      lim = new ConcurrencyLimiter({ max, },);
      this.limiters.set(provider, lim,);
    }

    return lim;
  }

  /**
   * Start a drain if one isn't already running. Idempotent.
   * @param provider - provider key
   * @returns void
   */
  private kickDrain(provider: string,): void {
    if (this.drains.has(provider,)) { return; }
    const drain = this.drainQueue(provider,);
    this.drains.set(provider, drain,);
    const clear = (): void => {
      this.clearDrain(provider, drain,);
    };

    // Drop any rejection from the background drain promise.
    drain.then(clear, clear,);
  }

  /**
   * Clear the drain guard for `provider` only while it still holds `drain`.
   * A stale drain must never delete the guard of a newer drain: that would
   * let a second drain run against the same provider queue.
   * @param provider - provider key
   * @param drain - the drain promise that owns the guard
   */
  private clearDrain(provider: string, drain: Promise<void> | undefined,): void {
    if (drain !== undefined && this.drains.get(provider,) === drain) {
      this.drains.delete(provider,);
    }
  }

  /**
   * Drain the queue for `provider`. Each iteration pops the next
   * priority entry; if cancelled it's skipped, otherwise a slot is
   * awaited, `runOne` is dispatched, and the loop re-checks the queue.
   * The loop exits when the queue empties.
   * @param provider - provider key
   * @returns void
   */
  private async drainQueue(provider: string,): Promise<void> {
    const queue = this.queues.get(provider,);
    if (!queue) { return; }
    const limiter = this.limiterFor(provider,);

    while (queue.size > 0) {
      let entry = queue.pop();
      while (entry && entry.handle.isCancelled()) { entry = queue.pop(); }
      if (!entry) { return; }

      const handle = entry.handle;
      // Track from dispatch (not runOne) so forgetProvider/cancel can reach
      // handles parked on limiter.acquire().
      this.running.track(provider, handle,);
      const release = await limiter.acquire();
      // Re-check cancellation after acquiring the slot; if it landed
      // during the await, release and try the next entry.
      if (entry.handle.isCancelled()) {
        this.running.untrack(provider, handle,);
        release();
        continue;
      }

      queueMicrotask(() => {
        this.runOne(handle, release,)
          .catch(noop,)
          .finally(() => {
            this.running.untrack(provider, handle,);
          },);
      },);
    }
  }

  /**
   * @param {InternalHandle<T>} handle
   * @param {() => void} release
   * @returns {Promise<void>}
   */
  private async runOne<T,>(handle: InternalHandle<T>, release: () => void,): Promise<void> {
    handle.transition("running",);
    let providerRun: Promise<T> | undefined;
    // settle() already fired onSettled for terminal resolve/reject/cancel;
    // the finally below only covers the never-settled path (queued entry
    // cancelled before run) — notifySettled() itself is idempotent, so
    // calling it unconditionally here can never double-fire.
    try {
      if (!handle.isCancelled()) {
        try {
          const timeout = AbortSignal.timeout(this.runTimeoutMs,);
          const signal = AbortSignal.any([handle.signal, timeout,],);
          const stopped = new Promise<never>((_, reject,) => {
            signal.addEventListener("abort", () => {
              if (timeout.aborted) {
                reject(new Error(`provider run timed out after ${String(this.runTimeoutMs,)}ms`,),);
                return;
              }

              const reason: unknown = handle.signal.reason;
              reject(reason instanceof Error ? reason : new Error("provider run aborted",),);
            }, { once: true, },);
          },);

          // A sync throw from req.run must not leave `stopped` unhandled when
          // its timeout/abort later fires without a race attached.
          stopped.catch(noop,);
          providerRun = handle.req.run(signal,);
          const value = await Promise.race([providerRun, stopped,],);
          if (!handle.isCancelled()) {
            handle.resolve(value,);
          }
        } catch (err) {
          handle.reject(err,);
        }
      }
    } finally {
      handle.notifySettled();
      // Slot release is intentionally decoupled from provider-run settlement:
      // timeout/cancel must free the slot, while tracked running state (and
      // therefore forgetProvider drain) waits for providerRun below.
      // ponytail: shared slot accounting; add per-provider slot ownership if
      // slot-vs-drain coupling becomes a problem.
      release();
      this.kickDrain(handle.req.provider,);
    }

    // Keep the tracked running state alive until the REAL provider promise
    // settles, even if the race already settled via abort/timeout: the
    // caller untracks after runOne resolves, so forgetProvider drain waits
    // for provider work instead of resolving early.
    if (providerRun) { await providerRun.catch(noop,); }
  }
}

function noop(): void {
  // Intentional no-op for swallowed rejections; ESLint flags empty bodies.
  return;
}
