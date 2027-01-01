// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-profile circuit breaker for external harness profiles (instance-owned;
 * mirrors the semantics of `src/generation/providers/call-with-failover.ts`
 * but is constructed per registry, never a module singleton — parallel test
 * suites must not share breaker state).
 *
 * States per profile: closed → open (N consecutive failures) → closed again
 * after `cooldownMs`. Thresholds come from the profile's `health` config;
 * defaults in `src/config/sections/harness.ts`.
 */

/** Injected clock so tests drive cooldowns without sleeps. */
export type HealthClock = () => number;

/** Real time, the production clock. */
export const realHealthClock: HealthClock = () => Date.now();

/** Breaker thresholds for one profile. */
export interface HealthThresholds {
  /** Consecutive failures before the breaker opens. */
  maxConsecutiveFailures: number;
  /** How long an open breaker blocks the profile (ms). */
  cooldownMs: number;
}

/**
 * The breaker key: the profile, plus the scope whose turns it judges. A
 * THREAD turns its own breaker, so a thread's failures never close the
 * profile for admins (and the reverse).
 * @param profile - the profile name
 * @param scope - the thread id, or undefined for the shared/admin path
 * @returns the composite key.
 */
function breakerKey(profile: string, scope: string | undefined,): string {
  return scope === undefined ? profile : `${profile}\u0000${scope}`;
}

/** Internal per-profile state. */
interface ProfileHealth {
  consecutiveFailures: number;
  openUntil: number;
  /** How many times this profile's breaker has opened. */
  trips: number;
}

/** */
export class ProfileBreaker {
  private readonly profiles = new Map<string, ProfileHealth>();
  private readonly thresholds: (profile: string,) => HealthThresholds;
  private readonly clock: HealthClock;

  /**
   * @param thresholds - per-profile thresholds (resolves config + defaults)
   * @param clock - time source; defaults to wall clock
   */
  constructor(
    thresholds: (profile: string,) => HealthThresholds,
    clock: HealthClock = realHealthClock,
  ) {
    this.thresholds = thresholds;
    this.clock = clock;
  }

  /**
   * Whether the profile may receive a dispatch now.
   * @param profile - profile name
   * @param scope - the thread id whose breaker is consulted; absent = shared
   * @returns true while the breaker is closed or the cooldown has elapsed.
   */
  allow(profile: string, scope?: string,): boolean {
    const h = this.profiles.get(breakerKey(profile, scope,),);
    if (!h) { return true; }
    return this.clock() >= h.openUntil;
  }

  /**
   * Record a successful turn: reset the failure count and close the breaker.
   * @param profile - profile name
   * @param scope - the thread id whose breaker is closed; absent = shared
   */
  onSuccess(profile: string, scope?: string,): void {
    const h = this.profiles.get(breakerKey(profile, scope,),);
    if (h) {
      h.consecutiveFailures = 0;
      h.openUntil = 0;
    }
  }

  /**
   * Record a failed turn; opens the breaker once failures reach the threshold.
   * The thresholds are always the PROFILE's; only the state is scoped.
   * @param profile - profile name
   * @param scope - the thread id whose breaker records the failure; absent = shared
   */
  onFailure(profile: string, scope?: string,): void {
    const { maxConsecutiveFailures, cooldownMs, } = this.thresholds(profile,);
    const h = this.entry(breakerKey(profile, scope,),);
    h.consecutiveFailures++;
    if (h.consecutiveFailures >= maxConsecutiveFailures) {
      h.openUntil = this.clock() + cooldownMs;
      h.consecutiveFailures = 0;
      // A trip is the moment the breaker OPENS. The count survives the
      // cooldown and the next success: it is how many times this profile
      // tripped, not whether it is tripped right now.
      h.trips++;
    }
  }

  /**
   * How many times the profile's breaker has opened.
   * @param profile - profile name
   * @returns the trip count (0 for a profile that never tripped).
   */
  tripCount(profile: string,): number {
    return this.profiles.get(profile,)?.trips ?? 0;
  }

  /**
   * Remaining open-breaker time for a profile.
   * @param profile - profile name
   * @returns ms still blocked, 0 when allowed.
   */
  cooldownRemainingMs(profile: string,): number {
    const h = this.profiles.get(profile,);
    if (!h) { return 0; }
    return Math.max(0, h.openUntil - this.clock(),);
  }

  /**
   * Get (creating if needed) one profile's health state.
   * @param profile - profile name
   * @returns the entry.
   */
  private entry(profile: string,): ProfileHealth {
    let h = this.profiles.get(profile,);
    if (!h) {
      h = { consecutiveFailures: 0, openUntil: 0, trips: 0, };
      this.profiles.set(profile, h,);
    }

    return h;
  }
}
