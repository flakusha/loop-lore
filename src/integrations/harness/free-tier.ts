// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Free-tier truth resolver.
 *
 * Free is vendor-advertised, per-model and client-restricted: only a FRESH
 * harness observation for one model on one flavor (the restricting client)
 * can claim it. Absence, staleness, non-harness sources and subscription-
 * credit consumption degrade to UNKNOWN (`free: null`). No I/O, no clock —
 * `now` is injected.
 */
import type { HarnessFlavor, } from "../../config/schema/harness";
import { toDate, } from "../../utils/date";

/** Observation freshness window (15 minutes). */
export const FREE_TIER_TTL_MS = 15 * 60 * 1000;

/** What an observer reported about a model's cost. */
export interface FreeTierObservation {
  model: string;
  flavor: HarnessFlavor;
  profile: string;
  /** `harness` = live harness listing; `static`/`provider` = non-live cost hints. */
  source: "harness" | "static" | "provider";
  /** `true` known zero cost, `false` known non-zero, `null` cost unknown. */
  free: boolean | null;
  /** ISO instant the observation was made. */
  observedAt: string;
  /** Vendor/documentation evidence URL, when the observation carries one. */
  evidenceUrl?: string | null;
  /** True when an advertised-zero model still spends subscription credits. */
  consumesSubscriptionCredits?: boolean;
}

/** The free-tier fact carried on a discovered model row. */
export interface FreeTierFact {
  model: string;
  flavor: HarnessFlavor;
  profile: string;
  /** `true` free, `false` known paid, `null` UNKNOWN. */
  free: boolean | null;
  source: FreeTierObservation["source"] | "none";
  observedAt: string | null;
  evidenceUrl: string | null;
}

/** Pure inputs for {@link resolveFreeTier}. */
export interface ResolveFreeTierOptions {
  model: string;
  flavor: HarnessFlavor;
  profile: string;
  /** The one observation that could corroborate this row, when one exists. */
  observation?: FreeTierObservation | null;
  /** Injected now (ISO string or epoch ms); only read for freshness checks. */
  now?: string | number;
  /** Freshness window; defaults to {@link FREE_TIER_TTL_MS}. */
  ttlMs?: number;
}

/**
 * Resolve one row's free-tier fact. Only a FRESH `source:"harness"`
 * observation with a known cost may set `free`; everything else is UNKNOWN.
 * @param options - identity, optional observation, injected now and TTL
 * @returns the fact; inputs are never mutated.
 */
export function resolveFreeTier(options: ResolveFreeTierOptions,): FreeTierFact {
  const base = {
    model: options.model,
    flavor: options.flavor,
    profile: options.profile,
  };

  const observation = options.observation;
  if (!observation || observation.source !== "harness") {
    return {
      ...base,
      free: null,
      source: observation?.source ?? "none",
      observedAt: observation?.observedAt ?? null,
      evidenceUrl: observation?.evidenceUrl ?? null,
    };
  }

  const observed = toDate(observation.observedAt,).getTime();

  const now = typeof options.now === "number"
    ? options.now
    : options.now === undefined
    ? NaN
    : toDate(options.now,).getTime();

  const ttl = options.ttlMs ?? FREE_TIER_TTL_MS;
  // Unparsable, missing, future-dated or stale evidence cannot claim free.
  if (!Number.isFinite(observed,) || !Number.isFinite(now,) || observed > now || now - observed > ttl) {
    return {
      ...base,
      free: null,
      source: observation.source,
      observedAt: observation.observedAt,
      evidenceUrl: observation.evidenceUrl ?? null,
    };
  }

  // TODO(operator, 2026-12-05): model subscription-credit accounting explicitly
  // and expose the ledger reason; until then an advertised-free model that
  // consumes credits is demoted to UNKNOWN.
  if (observation.consumesSubscriptionCredits === true) {
    return {
      ...base,
      free: null,
      source: observation.source,
      observedAt: observation.observedAt,
      evidenceUrl: observation.evidenceUrl ?? null,
    };
  }

  return {
    ...base,
    free: observation.free,
    source: observation.source,
    observedAt: observation.observedAt,
    evidenceUrl: observation.evidenceUrl ?? null,
  };
}
