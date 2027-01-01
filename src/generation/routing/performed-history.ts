// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared string-keyed performed-history store for failover ordering.
 * Used by generation and media routing; keeps the rolling-window policy in one place.
 */
import { type LedgerClock, realClock, } from "../../integrations/harness/usage-ledger";

/** Rolling performed-history window (lazy expiry). */
const WINDOW_MS = 600_000;
/** Bounded map + per-entry event cap. */
const ENTRY_CAP = 256;
const EVENTS_PER_ENTRY_CAP = 32;

interface Entry {
  events: Array<[number, boolean,]>;
}

/** Recent success/failure counts for one key. */
export interface PerformedHealth {
  successes: number;
  failures: number;
}

/** In-memory performed-history store keyed by a caller-provided string. */
export class StringKeyedPerformedHistory {
  private readonly entries = new Map<string, Entry>();
  private readonly clock: LedgerClock;

  /**
   * @param clock - time source; defaults to wall clock
   */
  constructor(clock: LedgerClock = realClock,) {
    this.clock = clock;
  }

  /**
   * Record one finished attempt.
   * @param key - stable key for the provider/model bucket
   * @param ok - whether the attempt succeeded
   */
  record(key: string, ok: boolean,): void {
    let entry = this.entries.get(key,);
    if (!entry) {
      if (this.entries.size >= ENTRY_CAP) {
        return;
      }

      entry = { events: [], };
      this.entries.set(key, entry,);
    }

    const now = this.clock();
    entry.events = entry.events.filter(([t,],) => now - t < WINDOW_MS);
    entry.events.push([now, ok,],);
    if (entry.events.length > EVENTS_PER_ENTRY_CAP) {
      entry.events.splice(0, entry.events.length - EVENTS_PER_ENTRY_CAP,);
    }
  }

  /**
   * Recent health for one key (window-filtered; expired events drop lazily).
   * @param key - stable key for the provider/model bucket
   * @returns success/failure counts inside the rolling window
   */
  health(key: string,): PerformedHealth {
    const entry = this.entries.get(key,);
    if (!entry) {
      return { successes: 0, failures: 0, };
    }

    const now = this.clock();
    entry.events = entry.events.filter(([t,],) => now - t < WINDOW_MS);

    let successes = 0;
    let failures = 0;
    for (const [, ok,] of entry.events) {
      if (ok) {
        successes++;
      } else {
        failures++;
      }
    }

    return { successes, failures, };
  }

  /**
   * Stable-partition candidates: failure-dominated keys move behind the rest;
   * relative order inside each group is preserved, and when every candidate is
   * unhealthy the original order is returned unchanged.
   * @param candidates - ordered failover candidates
   * @param keyOfCandidate - maps a candidate to its performed-history key
   * @returns a new array; the input is not mutated
   */
  order<T,>(candidates: readonly T[], keyOfCandidate: (candidate: T,) => string,): T[] {
    const healthy: T[] = [];
    const unhealthy: T[] = [];
    for (const candidate of candidates) {
      const { successes, failures, } = this.health(keyOfCandidate(candidate,),);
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
