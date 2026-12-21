// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Ranking gate: applies the override document to Auto candidate pools.
 * Pure functions over an explicit document (defaults to the loaded one), so
 * every branch is testable without a database.
 */
import { sameModel, } from "./model-identity";
import type { Capability, } from "./ranking-metric";
import { parseMetric, } from "./ranking-metric";
import type { RankingOverrides, RankingSubjectOverride, } from "./ranking-overrides";
import { getRankingOverrides, } from "./ranking-overrides";
import { isSourceDisabled, } from "./ranking-sources";

/**
 * True when a metric is switched off (legacy and canonical names compare equal).
 * @param metric - stored or canonical metric name
 * @param overrides - document in effect
 */
export function isMetricDisabled(metric: string, overrides: RankingOverrides = getRankingOverrides(),): boolean {
  const canonical = parseMetric(metric,).canonical;
  return overrides.disabledMetrics.some((entry,) => parseMetric(entry,).canonical === canonical);
}

/**
 * True when a ranking row survives the source and metric kill switches.
 * @param row - row source/metric
 * @param overrides - document in effect
 */
export function isRankingRowAllowed(
  row: { source: string; metric: string },
  overrides: RankingOverrides = getRankingOverrides(),
): boolean {
  return !isSourceDisabled(row.source, overrides,) && !isMetricDisabled(row.metric, overrides,);
}

function matches(entry: RankingSubjectOverride, subject: string, capability: Capability,): boolean {
  if (entry.capability !== undefined && entry.capability !== capability) { return false; }
  return sameModel(entry.subject, subject,);
}

/**
 * True when the subject is excluded from Auto for this capability.
 * @param subject - provider model id
 * @param capability - workload being routed
 * @param overrides - document in effect
 */
export function isSubjectExcluded(
  subject: string,
  capability: Capability,
  overrides: RankingOverrides = getRankingOverrides(),
): boolean {
  return overrides.excludes.some((entry,) => matches(entry, subject, capability,));
}

/**
 * The first banned subject among the inputs, or null.
 * @param subjects - model subjects to test
 * @param overrides - document in effect
 */
export function bannedSubject(
  subjects: readonly string[],
  overrides: RankingOverrides = getRankingOverrides(),
): string | null {
  for (const subject of subjects) {
    if (overrides.bans.some((ban,) => sameModel(ban.subject, subject,))) { return subject; }
  }

  return null;
}

/**
 * Named error for a banned turn.
 * @param subject - banned model subject
 */
export function rankingModelBannedReason(subject: string,): string {
  return `ranking_model_banned:${subject}`;
}

/** Outcome of applying overrides to one Auto pool. */
export interface RankingGateResult {
  candidates: string[];
  /** Subject that tripped a ban, if any. */
  banned: string | null;
  /** Named error for a banned turn (`ranking_model_banned:<subject>`). */
  reason: string | null;
}

/**
 * Apply overrides to one Auto pool: bans and excludes drop candidates, pins
 * move to the front. An explicit pin keeps the pin guarantee (pin/exclude
 * ordering is skipped) but a ban still fails the turn.
 * @param input - candidates, capability, overrides, and an optional explicit pin
 */
export function applyRankingOverrides(input: {
  candidates: readonly string[];
  capability: Capability;
  overrides?: RankingOverrides;
  pinned?: string | null;
},): RankingGateResult {
  const overrides = input.overrides ?? getRankingOverrides();
  const pinned = input.pinned?.trim();
  if (pinned !== undefined && pinned !== "") {
    const banned = bannedSubject([pinned,], overrides,);
    return banned === null
      ? { candidates: [pinned,], banned: null, reason: null, }
      : { candidates: [], banned, reason: rankingModelBannedReason(banned,), };
  }

  const allowed = input.candidates.filter((candidate,) =>
    bannedSubject([candidate,], overrides,) === null && !isSubjectExcluded(candidate, input.capability, overrides,)
  );

  const ordered: string[] = [];
  for (const pin of overrides.pins) {
    if (pin.capability !== undefined && pin.capability !== input.capability) { continue; }
    const match = allowed.find((candidate,) => sameModel(pin.subject, candidate,) && !ordered.includes(candidate,));
    if (match !== undefined) { ordered.push(match,); }
  }

  for (const candidate of allowed) {
    if (!ordered.includes(candidate,)) { ordered.push(candidate,); }
  }

  return { candidates: ordered, banned: null, reason: null, };
}
