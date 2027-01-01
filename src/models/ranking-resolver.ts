// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 270

/**
 * Unified ranking resolver: one authority-first read over `model_rankings`
 * rows. Admin hard controls drop rows, then the highest authority class with
 * evidence decides (never averaged across classes), then metric preference,
 * then a deterministic tie-break. Unknown/missing values are no candidate at
 * all, so callers keep their neutral prior instead of a fabricated zero.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { jsonParseOr, } from "../utils";
import { toDate, } from "../utils/date";
import { parseModelIdentity, sameModel, } from "./model-identity";
import { isMetricDisabled, } from "./ranking-gate";
import { parseMetric, storedMetricNames, } from "./ranking-metric";
import type { RankingOverrides, } from "./ranking-overrides";
import { getRankingOverrides, } from "./ranking-overrides";
import type { RankingAuthority, } from "./ranking-sources";
import { authorityOf, isSourceDisabled, } from "./ranking-sources";
import { latestRankings, } from "./rankings";

/** Ranking row fields the resolver reads (structural subset of the stored row). */
export interface RankingRowLike {
  subject_key: string;
  metric: string;
  value: number;
  source: string;
  basis: string;
  observed_at: string;
  expires_at: string | null;
  meta: string;
  unit?: string | null;
}

/** Published measurement used for statistical inseparability checks. */
export interface RankingSignal {
  score: number;
  stdError: number;
}

/** Options for {@link resolveRanking}. */
export interface ResolveRankingOptions {
  /** Metric preferences, best first (legacy or canonical names). */
  preferences: readonly string[];
  /** Clock override for expiry tests. */
  now?: number;
  /** Routing window for measured rows (defaults to 30 days). */
  routingWindowMs?: number;
  /** Admin override document (defaults to the loaded one). */
  overrides?: RankingOverrides;
  /** Reject a row that carries no routable signal (e.g. unpublished grades). */
  signalOf?: (row: RankingRowLike,) => RankingSignal | null;
  /** True when `signal` is statistically inseparable from the incumbent. */
  inseparable?: (signal: RankingSignal, incumbent: RankingSignal,) => boolean;
}

/** One resolved choice: the candidate, its winning row, and the signal. */
export interface ResolvedRanking {
  candidate: string;
  row: RankingRowLike;
  metric: string;
  signal: RankingSignal | null;
}

const AUTHORITY_TIERS: Record<RankingAuthority, number> = {
  "local-measured": 0,
  benchmark: 1,
  official: 1,
  community: 2,
  formula: 3,
};

/**
 * Authority class as a precedence tier: lower wins. Official sources are
 * benchmarks, so they share tier 1.
 * @param authority - registered authority class
 */
export function authorityTier(authority: RankingAuthority,): number {
  return AUTHORITY_TIERS[authority];
}

/**
 * True when the row's expiry is at or before the clock.
 * @param row - ranking row
 * @param now - epoch milliseconds
 */
export function isRowExpired(row: Pick<RankingRowLike, "expires_at">, now: number = Date.now(),): boolean {
  return row.expires_at !== null && toDate(row.expires_at,).getTime() <= now;
}

/** Default routing window for measured rows: older evidence informs history, not routing. */
export const DEFAULT_ROUTING_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * True when a measured row fell outside the routing window. Imported and
 * formula rows carry their own `expires_at`, so they are not double-aged.
 * @param row - ranking row
 * @param now - epoch milliseconds
 * @param windowMs - routing window in milliseconds
 */
export function isRowOutsideRoutingWindow(
  row: Pick<RankingRowLike, "basis" | "observed_at">,
  now: number = Date.now(),
  windowMs: number = DEFAULT_ROUTING_WINDOW_MS,
): boolean {
  if (row.basis !== "measured") { return false; }
  const observed = toDate(row.observed_at,).getTime();
  return Number.isFinite(observed,) && observed < now - windowMs;
}

/** Sample count from meta, 0 when absent (never NaN). */
export function rowSampleCount(meta: string,): number {
  const parsed = jsonParseOr<Record<string, unknown>>(meta ?? "", {},);
  for (const value of [parsed.messages, parsed.sample_count, parsed.sampleCount,]) {
    if (typeof value === "number" && Number.isFinite(value,)) { return value; }
  }

  return 0;
}

/**
 * True when a row survives expiry, the routing window, the source kill
 * switch, and the metric kill switch. Ban/pin/exclude are candidate-level
 * and live in `ranking-gate`.
 * @param row - ranking row
 * @param opts - clock, routing window and override document
 */
export function isRowAdmissible(
  row: RankingRowLike,
  opts: { now?: number; routingWindowMs?: number; overrides?: RankingOverrides } = {},
): boolean {
  const overrides = opts.overrides ?? getRankingOverrides();
  const now = opts.now ?? Date.now();
  return Number.isFinite(row.value,) &&
    !isRowExpired(row, now,) &&
    !isRowOutsideRoutingWindow(row, now, opts.routingWindowMs,) &&
    !isSourceDisabled(row.source, overrides,) &&
    !isMetricDisabled(row.metric, overrides,);
}

/**
 * Deterministic within-class tie-break: higher value, newer observation,
 * more samples, then source and subject names.
 * @param a - first row
 * @param b - second row
 */
export function compareRankingRows(a: RankingRowLike, b: RankingRowLike,): number {
  return b.value - a.value ||
    toDate(b.observed_at,).getTime() - toDate(a.observed_at,).getTime() ||
    rowSampleCount(b.meta,) - rowSampleCount(a.meta,) ||
    a.source.localeCompare(b.source,) ||
    a.subject_key.localeCompare(b.subject_key,);
}

/**
 * Resolve the best admissible row for one capability/purpose.
 *
 * Tiers are tried in authority order; inside a tier the metric preferences are
 * tried in order; inside a metric the highest-value candidate wins, keeping
 * input order on equal values and respecting the inseparability guard.
 *
 * @param candidates - provider model ids eligible for selection
 * @param rows - ranking rows (any source, may include expired rows)
 * @param opts - preferences, clock, overrides, and optional signal hooks
 * @returns the resolved choice, or null when nothing is admissible
 */
export function resolveRanking(
  candidates: readonly string[],
  rows: readonly RankingRowLike[],
  opts: ResolveRankingOptions,
): ResolvedRanking | null {
  const now = opts.now ?? Date.now();
  const admissible = rows.filter((row,) =>
    isRowAdmissible(row, { now, routingWindowMs: opts.routingWindowMs, overrides: opts.overrides, },)
  );

  const tiers = [...new Set(admissible.map((row,) => authorityTier(authorityOf(row.source,),)),),].sort((a, b,) =>
    a - b
  );

  for (const tier of tiers) {
    for (const preference of opts.preferences) {
      const metric = parseMetric(preference,).canonical;
      const metricRows = admissible.filter((row,) =>
        authorityTier(authorityOf(row.source,),) === tier && parseMetric(row.metric,).canonical === metric
      );

      if (metricRows.length === 0) { continue; }
      const best = bestForMetric(candidates, metricRows, opts,);
      if (best !== null) { return best; }
    }
  }

  return null;
}

function bestForMetric(
  candidates: readonly string[],
  rows: readonly RankingRowLike[],
  opts: ResolveRankingOptions,
): ResolvedRanking | null {
  let best: ResolvedRanking | null = null;
  for (const candidate of candidates) {
    const identity = parseModelIdentity(candidate,);
    const matching = rows.filter((row,) => sameModel(identity, row.subject_key,)).sort(compareRankingRows,);
    const row = matching[0];
    if (row === undefined) { continue; }

    const signal = opts.signalOf?.(row,) ?? null;
    if (opts.signalOf !== undefined && signal === null) { continue; }
    if (best === null) {
      best = { candidate, row, metric: parseMetric(row.metric,).canonical, signal, };
      continue;
    }

    if (row.value <= best.row.value) { continue; }
    if (
      opts.inseparable !== undefined && signal !== null && best.signal !== null &&
      opts.inseparable(signal, best.signal,)
    ) {
      break;
    }

    best = { candidate, row, metric: parseMetric(row.metric,).canonical, signal, };
  }

  return best;
}

/** Query for {@link loadRankingRows}. */
export interface RankingRowsQuery {
  scope: "global" | "instance" | "hardware";
  scopeKey?: string;
  /** Metric preferences; legacy names are queried alongside canonical ones. */
  preferences: readonly string[];
  source?: string;
  /** Clock and routing window for the admissibility filter. */
  now?: number;
  routingWindowMs?: number;
  /** Admin override document (defaults to the loaded one). */
  overrides?: RankingOverrides;
}

/**
 * Load latest-wins rows for every stored name of the preferences.
 * @param db - read-only query handle
 * @param query - scope and metric preferences
 */
export async function loadRankingRows(db: Kysely<DB>, query: RankingRowsQuery,): Promise<RankingRowLike[]> {
  const rows: RankingRowLike[] = [];
  for (const preference of query.preferences) {
    for (const metric of storedMetricNames(preference,)) {
      rows.push(
        ...await latestRankings(db, {
          scope: query.scope,
          ...(query.scopeKey === undefined ? {} : { scopeKey: query.scopeKey, }),
          metric,
          ...(query.source === undefined ? {} : { source: query.source, }),
        },),
      );
    }
  }

  return rows.filter((row,) =>
    isRowAdmissible(row, { now: query.now, routingWindowMs: query.routingWindowMs, overrides: query.overrides, },)
  );
}
