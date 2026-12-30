// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Performed-history ordering for media failover (autorouting Slice 11).
 * This is *local performed* history, not a remote-provider health probe: only
 * outcomes this process actually observed count, so it carries no
 * cross-user/silent-background-probe privacy semantics and no latency signal.
 * A media entry is a (kind, provider, model?) triple — kind matters because
 * image and video are independent surfaces, and model matters because one
 * provider can serve both healthy and broken models. A failed provider is
 * never excluded, only demoted behind clean alternatives (and an all-unhealthy
 * set keeps the caller's original order, so failover is never empty).
 *
 * State is in-memory and rolling-windowed (lazy expiry, mirroring the
 * usage-ledger / generation-history). The counters are intentionally coarse
 * (a success/failure tally) — exactly the input stable-partition ordering needs.
 *
 * Shared surface with generation-history.ts: the core rolling-window store
 * lives in performed-history.ts; this file keeps the media-specific key shape
 * and public API.
 */
import { type LedgerClock, realClock, } from "../../integrations/harness/usage-ledger";
import { type PerformedHealth, StringKeyedPerformedHistory, } from "./performed-history";

/** Media surface a performed outcome belongs to. */
export type MediaKind = "image" | "video";

/** Recent success/failure counts for one (kind, provider, model) key. */
export type MediaHealth = PerformedHealth;

/** In-memory performed-history store for media providers. */
export class MediaPerformedHistory {
  private readonly inner: StringKeyedPerformedHistory;

  /**
   * @param clock - time source; defaults to wall clock
   */
  constructor(clock: LedgerClock = realClock,) {
    this.inner = new StringKeyedPerformedHistory(clock,);
  }

  /**
   * Record one finished media attempt.
   * @param opts - surface kind, provider name, optional model id, outcome
   */
  record(opts: { kind: MediaKind; provider: string; model?: string; ok: boolean },): void {
    this.inner.record(keyOf(opts.kind, opts.provider, opts.model,), opts.ok,);
  }

  /**
   * Recent health for one key (window-filtered; expired events are
   * dropped lazily here, mirroring `UsageLedger.check`).
   * @param opts - surface kind, provider name, optional model id
   * @returns success/failure counts inside the rolling window
   */
  health(opts: { kind: MediaKind; provider: string; model?: string },): MediaHealth {
    return this.inner.health(keyOf(opts.kind, opts.provider, opts.model,),);
  }

  /**
   * Stable-partition candidates: providers whose recent window is
   * failure-dominated move behind the rest; relative order inside each
   * group is the caller's original order, and when every candidate is
   * unhealthy the original order is returned unchanged.
   * @param candidates - ordered failover candidates
   * @param kind - media surface
   * @param keyOfCandidate - provider name (the map key) + optional model
   * @returns a new array; the input is not mutated
   */
  order<T,>(
    candidates: readonly T[],
    kind: MediaKind,
    keyOfCandidate: (candidate: T,) => { provider: string; model?: string },
  ): T[] {
    return this.inner.order(candidates, (candidate,) => {
      const { provider, model, } = keyOfCandidate(candidate,);
      return keyOf(kind, provider, model,);
    },);
  }

  /** Drop all recorded history. Test seam for isolated suites. */
  clear(): void {
    this.inner.clear();
  }
}

function keyOf(kind: MediaKind, provider: string, model: string | undefined,): string {
  return `${kind}|${provider}|${model ?? ""}`;
}

/** Process-wide shared performed-history store (media surfaces). */
export const sharedMediaHistory = new MediaPerformedHistory();

/**
 * Record one finished media attempt on the shared store.
 * @param opts - surface kind, provider name, optional model id, outcome
 */
export function recordMediaOutcome(opts: { kind: MediaKind; provider: string; model?: string; ok: boolean },): void {
  sharedMediaHistory.record(opts,);
}

/**
 * Order media failover candidates by recent performed history.
 * @param candidates - ordered failover candidates (original order kept within groups)
 * @param kind - media surface
 * @param keyOfCandidate - provider name (+ optional model) per candidate
 * @returns candidates with failure-dominated providers deprioritized, never dropped
 */
export function orderByMediaHistory<T,>(
  candidates: readonly T[],
  kind: MediaKind,
  keyOfCandidate: (candidate: T,) => { provider: string; model?: string },
): T[] {
  return sharedMediaHistory.order(candidates, kind, keyOfCandidate,);
}

/** Drop all shared performed history. Test seam for isolated suites. */
export function clearMediaHistory(): void {
  sharedMediaHistory.clear();
}
