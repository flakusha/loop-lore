// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Quality-metrics projections for the admin analytics tab (admin.html) ──
// Split out of `admin-analytics.ts` under the 250-line size budget: the
// quality response types and their CSS-bar projections are one cohesive
// concern, consumed only by the analytics state.

/** Totals block of `/analytics/quality`. */
export interface QualityTotals {
  generations: number;
  withQualityMetrics: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  avgLatencyMs: number;
  avgTokensPerSecond: number;
  avgRepetitionRate: number;
}

/** Per-model quality row of `/analytics/quality`. */
export interface QualityModelRow {
  model: string | null;
  provider: string | null;
  generations: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  avgLatencyMs: number;
  avgTokensPerSecond: number;
  avgRepetitionRate: number;
}

/** Per-day quality trend row of `/analytics/quality`. */
export interface QualityTrendRow {
  date: string;
  generations: number;
  totalTokens: number;
  avgLatencyMs: number;
  avgTokensPerSecond: number;
  avgRepetitionRate: number;
}

/** Full `/analytics/quality` response. */
export interface QualityResponse {
  totals?: QualityTotals;
  byModel?: QualityModelRow[];
  trend?: QualityTrendRow[];
  finishReasons?: { reason: string; count: number }[];
}

/** Scale a value against the series max as a CSS bar percentage. */
function barPct(value: number, max: number,): number {
  return max > 0 ? Math.round(value / max * 100,) : 0;
}

/** Project the quality trend rows into CSS-bar friendly series. */
export function projectQualityTrend(
  rows: QualityTrendRow[] | undefined,
): (QualityTrendRow & { latencyPct: number; tokensPerSecondPct: number; repetitionPct: number })[] {
  const trend = Array.isArray(rows,) ? rows : [];
  const maxLatency = Math.max(1, ...trend.map((r,) => r?.avgLatencyMs ?? 0),);
  const maxTps = Math.max(1, ...trend.map((r,) => r?.avgTokensPerSecond ?? 0),);
  const maxRep = Math.max(0.0001, ...trend.map((r,) => r?.avgRepetitionRate ?? 0),);
  return trend.map((r,) => ({
    ...r,
    latencyPct: barPct(r?.avgLatencyMs ?? 0, maxLatency,),
    tokensPerSecondPct: barPct(r?.avgTokensPerSecond ?? 0, maxTps,),
    repetitionPct: barPct(r?.avgRepetitionRate ?? 0, maxRep,),
  }));
}

/** Project per-model quality rows into CSS-bar friendly series. */
export function projectQualityModels(
  rows: QualityModelRow[] | undefined,
): (QualityModelRow & { latencyPct: number; tokensPerSecondPct: number })[] {
  const models = Array.isArray(rows,) ? rows : [];
  const maxLatency = Math.max(1, ...models.map((m,) => m?.avgLatencyMs ?? 0),);
  const maxTps = Math.max(1, ...models.map((m,) => m?.avgTokensPerSecond ?? 0),);
  return models.map((m,) => ({
    ...m,
    latencyPct: barPct(m?.avgLatencyMs ?? 0, maxLatency,),
    tokensPerSecondPct: barPct(m?.avgTokensPerSecond ?? 0, maxTps,),
  }));
}

/** Project finish reasons into CSS-bar friendly series. */
export function projectFinishReasons(
  rows: { reason: string; count: number }[] | undefined,
): { reason: string; count: number; pct: number }[] {
  const reasons = Array.isArray(rows,) ? rows : [];
  const max = Math.max(1, ...reasons.map((r,) => r?.count ?? 0),);
  return reasons.map((r,) => ({
    reason: r?.reason ?? "",
    count: r?.count ?? 0,
    pct: barPct(r?.count ?? 0, max,),
  }));
}
