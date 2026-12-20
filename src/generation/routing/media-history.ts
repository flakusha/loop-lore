// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Performed-history ordering for media failover (autorouting Slice 11).
 *
 * Image/video failover attempts were per-request only (`FailoverAttempt[]`
 * on the failure outcome, never persisted), so every request re-tried
 * providers that had just failed. This is the smallest persisted seam,
 * mirroring `TokenLedger`/`UsageLedger`: an in-memory module singleton,
 * bounded map, rolling window, lazy expiry — no DB migration. Restart
 * resets history (failures re-fold on the next attempts), same parity
 * as the token ledger.
 *
 * Ordering rule: a candidate whose recent window has more failures than
 * successes is deprioritized behind the rest. Candidates are NEVER
 * excluded — a pinned/explicit choice and the all-unhealthy case both
 * still dispatch in (stable) original order.
 */
import { type LedgerClock, realClock, } from "../../integrations/harness/usage-ledger";

/** Media surface a performed outcome belongs to. */
export type MediaKind = "image" | "video";

/** Rolling performed-history window (lazy expiry, `UsageLedger` parity). */
const WINDOW_MS = 600_000;
/** Bounded map + per-entry event cap (cache-hint parity). */
const ENTRY_CAP = 256;
const EVENTS_PER_ENTRY_CAP = 32;

interface MediaEntry {
  events: Array<[number, boolean,]>;
}

/** Recent success/failure counts for one (kind, provider, model) key. */
export interface MediaHealth {
  successes: number;
  failures: number;
}

/** In-memory performed-history store for media providers. */
export class MediaPerformedHistory {
  private readonly entries = new Map<string, MediaEntry>();
  private readonly clock: LedgerClock;

  /**
   * @param clock - time source; defaults to wall clock
   */
  constructor(clock: LedgerClock = realClock,) {
    this.clock = clock;
  }

  /**
   * Record one finished media attempt.
   * @param opts - surface kind, provider name, optional model id, outcome
   */
  record(opts: { kind: MediaKind; provider: string; model?: string; ok: boolean },): void {
    const key = keyOf(opts.kind, opts.provider, opts.model,);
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
   * @param opts - surface kind, provider name, optional model id
   * @returns success/failure counts inside the rolling window
   */
  health(opts: { kind: MediaKind; provider: string; model?: string },): MediaHealth {
    const entry = this.entries.get(keyOf(opts.kind, opts.provider, opts.model,),);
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
    const healthy: T[] = [];
    const unhealthy: T[] = [];
    for (const candidate of candidates) {
      const { provider, model, } = keyOfCandidate(candidate,);
      const { successes, failures, } = this.health({ kind, provider, model, },);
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
