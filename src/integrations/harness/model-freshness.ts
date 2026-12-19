// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounded freshness for a live harness model listing. A static fallback has
 * no listing timestamp and can never be fresh: a failed listing must not
 * turn a configured model id into a confirmed free one.
 */

/** Maximum age of a live listing before its price is treated as unknown. */
export const HARNESS_MODEL_FRESHNESS_MS = 5 * 60_000;

/** Provenance a priced discovery entry must carry to confirm a price. */
export interface HarnessListingProvenance {
  source: "harness" | "static";
  /** Epoch ms from the successful listing; absent on static/unknown entries. */
  discoveredAt?: number;
}

/**
 * Whether an entry came from a live listing still inside the freshness bound.
 * @param entry - discovery entry's listing provenance
 * @param now - caller-supplied clock reading (epoch ms)
 * @param freshnessMs - upper bound on the listing age
 * @returns true only for a live, recent, non-future listing.
 */
export function isFreshHarnessModel(
  entry: HarnessListingProvenance,
  now: number,
  freshnessMs: number = HARNESS_MODEL_FRESHNESS_MS,
): boolean {
  if (entry.source !== "harness" || entry.discoveredAt === undefined || !Number.isFinite(entry.discoveredAt,)) {
    return false;
  }

  const age = now - entry.discoveredAt;
  return age >= 0 && age <= freshnessMs;
}

/**
 * Price a discovery entry for prognosis: a zero price is free only when a
 * live, fresh listing carried it; otherwise the cost is unknown (fail closed).
 * @param entry - discovery entry's listing provenance
 * @param published - the provider's published USD per 1k tokens
 * @param now - caller-supplied clock reading (epoch ms)
 * @param freshnessMs - upper bound on the listing age
 * @returns the published price, with unconfirmed zero demoted to undefined.
 */
export function confirmedModelCost(
  entry: HarnessListingProvenance,
  published: number | undefined,
  now: number,
  freshnessMs: number = HARNESS_MODEL_FRESHNESS_MS,
): number | undefined {
  if (published !== 0) { return published; }
  return isFreshHarnessModel(entry, now, freshnessMs,) ? published : undefined;
}
