// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Grade authority for alias promotion. Pure: benchmark > observed > shadow,
 * limit-labelled attempts never enter a grade, and a regrade gets new markers
 * instead of rewriting an old row. Raw error text is classified, never echoed.
 */

// TODO(operator, 2026-12-05): revisit grade-source precedence, disagreement
// threshold and the 24h/30-sample/180d windows once more benchmark data lands.

import { parseExpiryMs, } from "../utils/date";

/** Trust order for quality grades. */
export type GradeSource = "benchmark" | "observed" | "shadow";
export type LimitLabelReason = "429" | "quota" | "rpm" | "token-cap";

/** Metadata only; `errorMessage` is scanned for a label, never emitted. */
export interface AttemptLabels {
  errorMessage?: string | null;
  reason?: string | null;
}

export interface GradeCandidate {
  source: GradeSource;
  score: number;
  observedAt: string;
  sampleCount: number;
  rubricVersion: string;
  idempotencyKey: string;
  /** A limit-labelled candidate is excluded from authority entirely. */
  limitLabeled?: boolean;
}

export interface AuthorityOptions {
  now: string;
  /** Defaults to benchmark → observed → shadow. */
  order?: readonly GradeSource[];
  maxAgeMs?: number;
  minSamples?: number;
  /** Absolute score gap that counts as a disagreement. Defaults to 0.2. */
  disagreementDelta?: number;
}

export interface GradeDisagreement {
  high: GradeSource;
  low: GradeSource;
  delta: number;
}

export interface AuthorityResult {
  chosen: GradeCandidate | null;
  basis: GradeSource | null;
  disagreement: GradeDisagreement | null;
  excluded: number;
  considered: GradeSource[];
}

export interface RegradeMarkers {
  rubricVersion: string;
  idempotencyKey: string;
}

const LIMIT_LABEL = /\b429\b|\bquota\b|\brpm\b|\btoken[-_ ]?cap\b|\btokensperday\b/i;
const DEFAULT_ORDER: readonly GradeSource[] = ["benchmark", "observed", "shadow",];
const DEFAULT_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;
const DEFAULT_MIN_SAMPLES = 1;
const DEFAULT_DISAGREEMENT_DELTA = 0.2;

/**
 * Classify a limit label without retaining the message text.
 * @param labels - error message and/or a closed reason value
 * @returns the limit reason, or null for a generic failure
 */
/** Normalize camelCase/separators; never retain the original text. */
function normalized(text: string,): string {
  return text.slice(0, 512,)
    .replace(/([a-z])([A-Z])/g, "$1 $2",)
    .replace(/([a-zA-Z])([0-9])/g, "$1 $2",)
    .replace(/([0-9])([a-zA-Z])/g, "$1 $2",)
    .toLowerCase()
    .replace(/[_-]+/g, " ",);
}

export function limitLabelReason(labels: AttemptLabels,): LimitLabelReason | null {
  // Closed taxonomy reasons arrive snake_cased (quota_exceeded); normalize first.
  const reason = normalized(labels.reason ?? "",);
  if (reason === "429") { return "429"; }
  if (reason.includes("quota",)) { return "quota"; }
  if (reason === "rpm" || reason.includes("rate limit",)) { return "rpm"; }
  if (reason.includes("token cap",) || reason.includes("tokens per day",)) { return "token-cap"; }
  const text = labels.errorMessage ?? "";
  if (!LIMIT_LABEL.test(text,)) { return null; }
  if (/\b429\b/.test(text,)) { return "429"; }
  if (/\bquota\b/.test(text,)) { return "quota"; }
  if (/\brpm\b/.test(text,)) { return "rpm"; }
  return "token-cap";
}

/**
 * Whether an attempt must be excluded from a quality grade.
 * @param labels - attempt metadata
 * @returns true for a 429/quota/rate/token-cap label
 */
export function isLimitLabeledAttempt(labels: AttemptLabels,): boolean {
  return limitLabelReason(labels,) !== null;
}

/**
 * Resolve one authoritative grade. Stale, tiny and limit-labelled rows are
 * excluded; disagreement between the top two distinct sources is surfaced.
 * Inputs are never mutated.
 * @param candidates - grade rows from any sources
 * @param options - clock, optional order, freshness, sample floor and delta
 * @returns chosen row, basis, disagreement and exclusion count
 */
export function resolveGradeAuthority(
  candidates: readonly GradeCandidate[],
  options: AuthorityOptions,
): AuthorityResult {
  const now = parseExpiryMs(options.now,) ?? Number.NaN;
  const maxAge = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const minSamples = options.minSamples ?? DEFAULT_MIN_SAMPLES;
  const order = options.order ?? DEFAULT_ORDER;
  const delta = options.disagreementDelta ?? DEFAULT_DISAGREEMENT_DELTA;
  let excluded = 0;
  const eligible = new Map<GradeSource, GradeCandidate>();

  for (const candidate of candidates) {
    if (candidate.limitLabeled) {
      excluded += 1;
      continue;
    }

    const observed = parseExpiryMs(candidate.observedAt,) ?? Number.NaN;
    if (
      !Number.isFinite(now,) || !Number.isFinite(observed,) || observed > now ||
      now - observed > maxAge || !Number.isFinite(candidate.score,) ||
      !Number.isFinite(candidate.sampleCount,) || candidate.sampleCount < minSamples ||
      !order.includes(candidate.source,)
    ) {
      continue;
    }

    const current = eligible.get(candidate.source,);
    if (!current || candidate.observedAt > current.observedAt) {
      eligible.set(candidate.source, candidate,);
    }
  }

  const ranked = [...eligible.entries(),].sort((a, b,) => order.indexOf(a[0],) - order.indexOf(b[0],));
  const chosen = ranked[0]?.[1] ?? null;
  const runnerUp = ranked[1];
  const gap = chosen && runnerUp ? Math.abs(chosen.score - runnerUp[1].score,) : 0;
  const disagreement = chosen && runnerUp && gap >= delta
    ? { high: ranked[0]![0], low: runnerUp[0], delta: Math.round(gap * 10000,) / 10000, }
    : null;

  return {
    chosen,
    basis: chosen?.source ?? null,
    disagreement,
    excluded,
    considered: ranked.map(([source,],) => source),
  };
}

/**
 * Markers for one later regrade. Never reuses an old key and never mutates
 * the previous markers; old grade rows stay untouched.
 * @param previous - the markers of the row being regraded
 * @param generation - positive regrade sequence; defaults to 1
 * @returns a distinct rubric version and idempotency key
 */
export function nextRegradeMarkers(previous: RegradeMarkers, generation = 1,): RegradeMarkers {
  const sequence = Number.isFinite(generation,) && generation > 0 ? Math.trunc(generation,) : 1;
  return {
    rubricVersion: `${previous.rubricVersion}-regrade-${sequence}`,
    idempotencyKey: `${previous.idempotencyKey}-regrade-${sequence}`,
  };
}
