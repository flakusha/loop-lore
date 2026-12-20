// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Performed-history ordering for generation failover candidates
 * (autorouting Slice 6 priors).
 *
 * Mirrors `media-history.ts`: bounded in-memory store, lazy window
 * expiry, injected clock for tests, failure-stable-partition BEFORE
 * success within the window, never excludes a candidate, and the
 * all-unhealthy case keeps the caller's original order. Keyed by
 * (provider, entry model) exactly like the circuit breaker in
 * `call-with-failover.ts`: the instance-default entry keys on the
 * plain provider name, per-model entries on `provider|model`.
 *
 * Why a new store rather than reuse: the circuit breaker keeps only
 * consecutive-failure/cooldown state (no windowed success/failure
 * ratio, and its semantics are exclusion, not ordering), and routing
 * decision records capture candidate order/winner only — neither
 * carries per-attempt performed outcomes at this seam. Outcomes are
 * recorded by `callWithFailover` on each finished attempt.
 *
 * Precedence (enforced by `buildFailoverList` in providers/registry.ts):
 * hard filters first (ToS pool, shared-ledger exhaustion, router
 * capability eligibility), then this performed prior, then the
 * router's cost/scenario/advisory ordering within each partition.
 */
import { type LedgerClock, realClock, } from "../../integrations/harness/usage-ledger";

/** Rolling performed-history window (lazy expiry, `UsageLedger` parity). */
const WINDOW_MS = 600_000;
/** Bounded map + per-entry event cap (media-history parity). */
const ENTRY_CAP = 256;
const EVENTS_PER_ENTRY_CAP = 32;

interface GenerationEntry {
  events: Array<[number, boolean,]>;
}

/** Recent success/failure counts for one (provider, model) key. */
export interface GenerationHealth {
  successes: number;
  failures: number;
}

/** In-memory performed-history store for generation providers. */
export class GenerationPerformedHistory {
  private readonly entries = new Map<string, GenerationEntry>();
  private readonly clock: LedgerClock;

  /**
   * @param clock - time source; defaults to wall clock
   */
  constructor(clock: LedgerClock = realClock,) {
    this.clock = clock;
  }

  /**
   * Record one finished generation attempt.
   * @param opts - provider name, optional entry model, outcome
   */
  record(opts: { provider: string; model?: string; ok: boolean },): void {
    const key = keyOf(opts.provider, opts.model,);
    let entry = this.entries.get(key,);
    if (!entry) {
      if (this.entries.size >= ENTRY_CAP) { return; }
      entry = { events: [], };
      this.entries.set(key, entry,);
    }

    const now = this.clock();
    entry.events = entry.events.filter(([t,],) => now - t < WINDOW_MS);
    entry.events.push([now, opts.ok,],);
    if (entry.events.length > EVENTS_PER_ENTRY_CAP) {
      entry.events.splice(0, entry.events.length - EVENTS_PER_ENTRY_CAP,);
    }
  }

  /**
   * Recent health for one key (window-filtered; expired events are
   * dropped lazily here, mirroring `UsageLedger.check`).
   * @param opts - provider name, optional entry model
   * @returns success/failure counts inside the rolling window
   */
  health(opts: { provider: string; model?: string },): GenerationHealth {
    const entry = this.entries.get(keyOf(opts.provider, opts.model,),);
    if (!entry) { return { successes: 0, failures: 0, }; }
    const now = this.clock();
    entry.events = entry.events.filter(([t,],) => now - t < WINDOW_MS);

    let successes = 0;
    let failures = 0;
    for (const [, ok,] of entry.events) {
      if (ok) { successes++; }
      else { failures++; }
    }

    return { successes, failures, };
  }

  /**
   * Stable-partition candidates: entries whose recent window is
   * failure-dominated move behind the rest; relative order inside each
   * group is the caller's original order, and when every candidate is
   * unhealthy the original order is returned unchanged.
   * @param candidates - ordered failover candidates
   * @param keyOfCandidate - provider name (the map key) + optional entry model
   * @returns a new array; the input is not mutated
   */
  order<T,>(
    candidates: readonly T[],
    keyOfCandidate: (candidate: T,) => { provider: string; model?: string },
  ): T[] {
    const healthy: T[] = [];
    const unhealthy: T[] = [];
    for (const candidate of candidates) {
      const { provider, model, } = keyOfCandidate(candidate,);
      const { successes, failures, } = this.health({ provider, model, },);
      if (failures > successes) {
        unhealthy.push(candidate,);
      } else {
        healthy.push(candidate,);
      }
    }

    return healthy.length === 0 ? [...candidates,] : [...healthy, ...unhealthy,];
  }

  /** Drop all recorded history. Test seam for isolated suites. */
  clear(): void {
    this.entries.clear();
  }
}

function keyOf(provider: string, model: string | undefined,): string {
  return `${provider}|${model ?? ""}`;
}

/** Process-wide shared performed-history store (generation surfaces). */
export const sharedGenerationHistory = new GenerationPerformedHistory();

/**
 * Record one finished generation attempt on the shared store.
 * @param opts - provider name, optional entry model, outcome
 */
export function recordGenerationOutcome(opts: { provider: string; model?: string; ok: boolean },): void {
  sharedGenerationHistory.record(opts,);
}

/**
 * Order generation failover candidates by recent performed history.
 * @param candidates - ordered failover candidates
 * @param keyOfCandidate - provider name (the map key) + optional entry model
 * @returns a new array; the input is not mutated
 */
export function orderByGenerationHistory<T,>(
  candidates: readonly T[],
  keyOfCandidate: (candidate: T,) => { provider: string; model?: string },
): T[] {
  return sharedGenerationHistory.order(candidates, keyOfCandidate,);
}

/** Drop all shared performed history. Test seam for isolated suites. */
export function clearGenerationHistory(): void {
  sharedGenerationHistory.clear();
}
