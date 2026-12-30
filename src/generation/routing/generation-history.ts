// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Performed-history ordering for generation failover candidates
 * (autorouting Slice 6 priors). This is *local performed* history, not a
 * remote-provider health probe: only outcomes this process actually observed
 * count, so it carries no cross-user/silent-background-probe privacy
 * semantics and no latency/auth-shape signal. A generation entry is a
 * (provider, model?) pair — model matters because one provider can serve
 * both healthy and broken models, but a failed entry is never excluded, only
 * demoted behind clean alternatives (and an all-unhealthy set keeps the
 * caller's original order, so failover is never empty).
 *
 * State is in-memory and rolling-windowed (lazy expiry, mirroring the
 * usage-ledger). It is consulted only by `buildFailoverList`, never by a
 * pinned/cached `routing.selected`, so a user-pinned route is unaffected.
 * The counters are intentionally coarse (a success/failure tally, not
 * quality/cost/latency) — exactly the input stable-partition ordering needs.
 *
 * Shared surface with media-history.ts: the core rolling-window store lives
 * in performed-history.ts; this file keeps the generation-specific key shape
 * and public API.
 */
import { type LedgerClock, realClock, } from "../../integrations/harness/usage-ledger";
import { type PerformedHealth, StringKeyedPerformedHistory, } from "./performed-history";

/** Recent success/failure counts for one (provider, model) key. */
export type GenerationHealth = PerformedHealth;

/** In-memory performed-history store for generation providers. */
export class GenerationPerformedHistory {
  private readonly inner: StringKeyedPerformedHistory;

  /**
   * @param clock - time source; defaults to wall clock
   */
  constructor(clock: LedgerClock = realClock,) {
    this.inner = new StringKeyedPerformedHistory(clock,);
  }

  /**
   * Record one finished generation attempt.
   * @param opts - provider name, optional entry model, outcome
   */
  record(opts: { provider: string; model?: string; ok: boolean },): void {
    this.inner.record(keyOf(opts.provider, opts.model,), opts.ok,);
  }

  /**
   * Recent health for one key (window-filtered; expired events are
   * dropped lazily here, mirroring `UsageLedger.check`).
   * @param opts - provider name, optional entry model
   * @returns success/failure counts inside the rolling window
   */
  health(opts: { provider: string; model?: string },): GenerationHealth {
    return this.inner.health(keyOf(opts.provider, opts.model,),);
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
    return this.inner.order(candidates, (candidate,) => {
      const { provider, model, } = keyOfCandidate(candidate,);
      return keyOf(provider, model,);
    },);
  }

  /** Drop all recorded history. Test seam for isolated suites. */
  clear(): void {
    this.inner.clear();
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
