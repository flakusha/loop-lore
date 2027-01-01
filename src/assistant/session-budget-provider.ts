// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/session-budget-provider.ts
//
// Provider-limit seam of the session budget: the ACP profile a call spends
// from, its caps, and the usage-ledger view that decides them. Split out of
// session-budget.ts to keep that module within the size gate; re-exported
// there so callers keep importing from one place.

import { toDate, } from "../utils/date";

/** Provider-side limits one call is held to: requests/minute and tokens/day. */
export interface ProviderLimits {
  rpm?: number;
  tokensPerDay?: number;
}

/** The provider a call spends from, and the limits it is held to. */
export interface ProviderLimitCall {
  /** Harness profile name (the usage-ledger key). */
  profile: string;
  /** The profile's configured caps; absent keys are unlimited. */
  limits?: ProviderLimits;
}

/**
 * The provider-limit view of the harness usage ledger
 * (`src/integrations/harness/usage-ledger.ts` satisfies it structurally, so
 * the assistant layer reuses the ledger without importing the harness tree).
 */
export interface ProviderLimitLedger {
  check(profile: string, limits: ProviderLimits | undefined,):
    | { allowed: true }
    | { allowed: false; reason: "rpm" | "tokensPerDay" | "quota"; retryAtMs: number | null };
}

/** Constructor options contributed by the provider seam. */
export interface ProviderLimitOptions {
  /** Provider-side limits (the harness usage ledger); absent = in-memory only. */
  ledger?: ProviderLimitLedger;
}

/** Per-call options contributed by the provider seam. */
export interface ProviderLimitCallOptions {
  /**
   * The provider this call spends from (a harness profile and its caps).
   * When set AND the guard was built with a ledger, the provider's rolling
   * limits are enforced alongside the in-memory ones.
   */
  provider?: ProviderLimitCall;
}

/**
 * Ask the ledger whether one call may spend from its profile.
 * @param ledger - The provider-limit ledger view
 * @param call - The provider (profile and caps) the call spends from
 * @returns Human-readable failure detail, or null when the call is allowed
 */
export function providerLimitFailure(ledger: ProviderLimitLedger, call: ProviderLimitCall,): string | null {
  const verdict = ledger.check(call.profile, call.limits,);
  if (verdict.allowed) { return null; }
  const retry = verdict.retryAtMs === null ? "" : `; retry at ${toDate(verdict.retryAtMs,).toISOString()}`;
  return `${call.profile} is over its provider limit (${verdict.reason}${retry})`;
}
