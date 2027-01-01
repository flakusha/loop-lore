// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Boot-time shadow-grading catalog for advisory routing.
 *
 * The loader touches `model_characteristics` only — aggregate columns, never
 * `generation_attempts` (raw prompts/completions) or any other content table.
 * It runs once when the DB opens; routing itself never reads the DB. The holder
 * below holds the loaded rows for the two production `ModelRouter.route()`
 * callers, which inject them per call.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { toDate, } from "../utils/date";
import type { GradingCharacteristicRow, } from "./grading-shadow";

const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const SCAN_CAP = 5000;

/**
 * Allowlisted aggregate columns. No `id`, no raw text and no attempt rows:
 * the JSON columns are bounded opaque tag/ref labels produced by the grader.
 */
const CATALOG_COLUMNS = [
  "provider",
  "model",
  "profile",
  "tier",
  "task_type",
  "surface",
  "context_band",
  "verdict",
  "confidence",
  "sample_count",
  "use_scenario_tags_json",
  "pitfall_tags_json",
  "evidence_refs_json",
  "quality_score",
  "error_rate",
  "latency_p50_ms",
  "latency_p95_ms",
  "cost_per_1k_observed",
  "window_start",
  "window_end",
  "last_graded_at",
  "rubric_version",
  "source",
] as const;

export interface LoadCharacteristicsCatalogOptions {
  /** Off by default; `false`/absent means zero DB reads. */
  enabled?: boolean;
  /** Lookback in ms; 24h default, clamped to 7d. */
  windowMs?: number;
  /** Row cap; 50 default, 100 max. */
  limit?: number;
  /** Injected clock in ms since epoch; defaults to wall clock. */
  now?: number;
}

/** Clamp an operator knob to [min, max]; non-finite values use the default. */
function clamp(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const candidate = typeof value === "number" && Number.isFinite(value,)
    ? Math.trunc(value,)
    : fallback;

  return Math.min(Math.max(candidate, min,), max,);
}

/** Unknown or non-finite metrics stay null — never silently scored as zero. */
function finiteOrNull(value: number | null | undefined,): number | null {
  return typeof value === "number" && Number.isFinite(value,) ? value : null;
}

/**
 * Required-number fields use NaN for unknown: the analyzer already treats a
 * non-finite confidence/sample count/error rate as neutral, exactly like null.
 */
function numberOrUnknown(value: number | null | undefined,): number {
  return finiteOrNull(value,) ?? Number.NaN;
}

/**
 * Load recent aggregate characteristics, or `[]` immediately when disabled.
 * @param db - open DB handle; never touched when the flag is off
 * @param opts - enable flag, bounded window/limit and injected clock
 * @returns aggregate rows ready for advisory ranking
 * @throws {Error} when the DB query fails (no silent catch)
 */
export async function loadCharacteristicsCatalog(
  db: Kysely<DB>,
  opts: LoadCharacteristicsCatalogOptions = {},
): Promise<readonly GradingCharacteristicRow[]> {
  if (opts.enabled !== true) { return []; }

  const now = typeof opts.now === "number" && Number.isFinite(opts.now,)
    ? opts.now
    : Date.now();

  const windowMs = clamp(opts.windowMs, DEFAULT_WINDOW_MS, 0, MAX_WINDOW_MS,);
  const limit = Math.min(clamp(opts.limit, DEFAULT_LIMIT, 1, MAX_LIMIT,), SCAN_CAP,);
  const cutoff = toDate(now - windowMs,).toISOString();

  const rows = await db
    .selectFrom("model_characteristics",)
    .select([...CATALOG_COLUMNS,],)
    .where("window_end", ">=", cutoff,)
    .orderBy("window_end", "desc",)
    .limit(limit,)
    .execute();

  return rows.map((row,) => ({
    provider: row.provider,
    model: row.model,
    profile: row.profile,
    tier: row.tier,
    task_type: row.task_type,
    surface: row.surface,
    context_band: row.context_band,
    verdict: row.verdict,
    confidence: numberOrUnknown(row.confidence,),
    sample_count: numberOrUnknown(row.sample_count,),
    use_scenario_tags_json: row.use_scenario_tags_json ?? "",
    pitfall_tags_json: row.pitfall_tags_json ?? "",
    evidence_refs_json: row.evidence_refs_json ?? "",
    quality_score: finiteOrNull(row.quality_score,),
    error_rate: numberOrUnknown(row.error_rate,),
    latency_p50_ms: finiteOrNull(row.latency_p50_ms,),
    latency_p95_ms: finiteOrNull(row.latency_p95_ms,),
    cost_per_1k_observed: finiteOrNull(row.cost_per_1k_observed,),
    window_start: row.window_start,
    window_end: row.window_end,
    last_graded_at: row.last_graded_at ?? "",
    rubric_version: row.rubric_version,
    source: row.source ?? "",
  }));
}

/** The catalog loaded at boot. Empty until a caller populates it. */
let routingCatalog: readonly GradingCharacteristicRow[] = [];

/** Install the boot-time catalog. */
export function setRoutingCatalog(rows: readonly GradingCharacteristicRow[],): void {
  routingCatalog = rows;
}

/** Read the boot-time catalog for injection into a route call. */
export function getRoutingCatalog(): readonly GradingCharacteristicRow[] {
  return routingCatalog;
}
