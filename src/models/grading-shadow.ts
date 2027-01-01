// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 400

/**
 * Shadow grading — aggregate-only model characteristics from local telemetry.
 *
 * Nothing here calls a provider or re-runs a chat: observations are bounded
 * measurements (identity, outcome, latency, reported tokens/cost, tag refs).
 * Message text and user/chat ids never enter this module's contract or rows.
 * Missing measurements stay NULL; unknown or ambiguous inputs are skipped.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { jsonParseOr, jsonStringifyOr, safeJsonParse, } from "../utils";
import { parseExpiryMs, toDate, } from "../utils/date";
import { isLimitLabeledAttempt, nextRegradeMarkers, type RegradeMarkers, } from "./alias-grade-authority";

const MAX_ROWS = 500;
const MAX_WINDOW_MS = 24 * 60 * 60 * 1000;
const MIN_WINDOW_MS = 60_000;
const MAX_TAGS = 16;
const MAX_REFS = 16;
const MAX_REF_LENGTH = 128;
const MIN_TAG_COUNT = 2;

// Both grading tables are part of the generated `DB` type.

/** One bounded, aggregate-only measurement. Refs are opaque labels, never row ids. */
export interface GradingObservation {
  provider: string;
  model: string;
  profile?: string | null;
  tier?: string | null;
  taskType?: string | null;
  surface?: string | null;
  contextBand?: string | null;
  outcome: "ok" | "error";
  latencyMs?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costUsd?: number | null;
  scenarioTags?: readonly string[];
  pitfallTags?: readonly string[];
  evidenceRefs?: readonly string[];
}

/** A `model_characteristics` row without its generated id. */
export interface GradingCharacteristicRow {
  provider: string;
  model: string;
  profile: string;
  tier: string;
  task_type: string;
  surface: string;
  context_band: string;
  verdict: string;
  confidence: number;
  sample_count: number;
  use_scenario_tags_json: string;
  pitfall_tags_json: string;
  evidence_refs_json: string;
  quality_score: number | null;
  error_rate: number;
  latency_p50_ms: number | null;
  latency_p95_ms: number | null;
  cost_per_1k_observed: number | null;
  window_start: string;
  window_end: string;
  last_graded_at: string;
  rubric_version: string;
  source: string;
}

/** Counts only — no identifiers or payloads. */
export interface GradingStats {
  observations: number;
  skipped: number;
  groups: number;
  characteristics: number;
}

export interface GradeOptions {
  windowStart: string;
  windowEnd: string;
  rubricVersion: string;
  source: string;
  now?: string;
}

export interface GradeResult {
  rows: GradingCharacteristicRow[];
  stats: GradingStats;
}

interface GradingWindow {
  from: string;
  to: string;
}

function text(value: unknown, max = MAX_REF_LENGTH,): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
}

function optionalNumberOk(value: unknown,): boolean {
  return value === null || value === undefined ||
    (typeof value === "number" && Number.isFinite(value,) && value >= 0);
}

function refsOk(value: readonly string[] | undefined, max: number,): boolean {
  return value === undefined ||
    (value.length <= max && value.every((ref,) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref,)));
}

function valid(observation: GradingObservation,): boolean {
  return text(observation.provider, 128,) !== null && text(observation.model, 128,) !== null &&
    [observation.profile, observation.tier, observation.taskType, observation.surface, observation.contextBand,]
      .every((field,) => field === null || field === undefined || text(field,) !== null) &&
    (observation.outcome === "ok" || observation.outcome === "error") &&
    optionalNumberOk(observation.latencyMs,) && optionalNumberOk(observation.inputTokens,) &&
    optionalNumberOk(observation.outputTokens,) && optionalNumberOk(observation.costUsd,) &&
    refsOk(observation.scenarioTags, MAX_TAGS,) && refsOk(observation.pitfallTags, MAX_TAGS,) &&
    refsOk(observation.evidenceRefs, MAX_REFS,);
}

function round(value: number, digits: number,): number {
  const factor = 10 ** digits;
  return Math.round(value * factor,) / factor;
}

function percentile(sorted: readonly number[], fraction: number,): number | null {
  if (sorted.length === 0) { return null; }
  return round(sorted[Math.ceil(fraction * sorted.length,) - 1] ?? sorted[sorted.length - 1]!, 3,);
}

function byName(a: string, b: string,): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function topRefs(values: readonly string[], minCount: number,): string[] {
  const counts = new Map<string, number>();
  for (const value of values) { counts.set(value, (counts.get(value,) ?? 0) + 1,); }
  return [...counts.entries(),]
    .filter(([, count,],) => count >= minCount)
    .sort((a, b,) => b[1] - a[1] || byName(a[0], b[0],))
    .map(([value,],) => value)
    .slice(0, MAX_TAGS,);
}

/**
 * Deterministically roll observations into characteristic rows.
 * @param observations - bounded measurements; invalid ones are skipped
 * @param options - window, rubric version and source
 * @returns one row per valid identity plus counts
 * @throws {Error} when the window or rubric/source is invalid
 */
export function gradeObservations(
  observations: readonly GradingObservation[],
  options: GradeOptions,
): GradeResult {
  const startMs = parseExpiryMs(options.windowStart,) ?? Number.NaN;
  const endMs = parseExpiryMs(options.windowEnd,) ?? Number.NaN;
  if (
    !Number.isFinite(startMs,) || !Number.isFinite(endMs,) ||
    startMs > endMs || text(options.rubricVersion, 64,) === null ||
    text(options.source, 64,) === null
  ) {
    throw new Error("Invalid grading options",);
  }

  const groups = new Map<string, GradingObservation[]>();
  let skipped = 0;
  for (const observation of observations) {
    if (!valid(observation,)) {
      skipped += 1;
      continue;
    }

    const identity = [
      observation.provider,
      observation.model,
      observation.profile ?? null,
      observation.tier ?? null,
      observation.taskType ?? null,
      observation.surface ?? null,
      observation.contextBand ?? null,
    ];

    const key = jsonStringifyOr(identity,);
    const group = groups.get(key,);
    if (group) { group.push(observation,); }
    else { groups.set(key, [observation,],); }
  }

  const rows: GradingCharacteristicRow[] = [];
  for (const [key, group,] of [...groups.entries(),].sort((a, b,) => byName(a[0], b[0],))) {
    const [provider, model, profile, tier, taskType, surface, contextBand,] = jsonParseOr<string[]>(key, [],);
    const latencies = group.map((o,) => o.latencyMs).filter((v,): v is number => typeof v === "number")
      .sort((a, b,) => a - b);

    const errors = group.filter((o,) => o.outcome === "error").length;
    const errorRate = round(errors / group.length, 4,);
    const pairs = group.filter((o,) =>
      o.costUsd !== null && o.costUsd !== undefined &&
      (o.inputTokens !== null && o.inputTokens !== undefined || o.outputTokens !== null && o.outputTokens !== undefined)
    );

    const tokens = pairs.reduce((sum, o,) => sum + (o.inputTokens ?? 0) + (o.outputTokens ?? 0), 0,);
    const cost = pairs.length > 0 && tokens > 0
      ? round(pairs.reduce((sum, o,) => sum + (o.costUsd ?? 0), 0,) / tokens * 1000, 6,)
      : null;

    // ponytail: DB identity columns are NOT NULL; "" means unspecified, never an invented identity.
    rows.push({
      provider: provider ?? "",
      model: model ?? "",
      profile: profile ?? "",
      tier: tier ?? "",
      task_type: taskType ?? "",
      surface: surface ?? "",
      context_band: contextBand ?? "",
      verdict: group.length < 5 ? "insufficient" : errorRate > 0.2 ? "poor" : errorRate > 0.05 ? "caution" : "good",
      confidence: round(Math.min(1, group.length / 20,), 3,),
      sample_count: group.length,
      use_scenario_tags_json: jsonStringifyOr(topRefs(group.flatMap((o,) => o.scenarioTags ?? []), MIN_TAG_COUNT,),),
      pitfall_tags_json: jsonStringifyOr(topRefs(group.flatMap((o,) => o.pitfallTags ?? []), MIN_TAG_COUNT,),),
      evidence_refs_json: jsonStringifyOr(
        topRefs(group.flatMap((o,) => o.evidenceRefs ?? []), 1,).slice(0, MAX_REFS,),
      ),
      quality_score: round(1 - errorRate, 4,),
      error_rate: errorRate,
      latency_p50_ms: percentile(latencies, 0.5,),
      latency_p95_ms: percentile(latencies, 0.95,),
      cost_per_1k_observed: cost,
      window_start: options.windowStart,
      window_end: options.windowEnd,
      last_graded_at: options.now ?? new Date().toISOString(),
      rubric_version: options.rubricVersion,
      source: options.source,
    },);
  }

  return {
    rows,
    stats: { observations: observations.length, skipped, groups: groups.size, characteristics: rows.length, },
  };
}

/**
 * Clamp a grading window to the past day, never into the future.
 * @param options - optional `now` (ISO) and `windowMs`
 * @returns the clamped [from, to] window
 * @throws {Error} when `now` is not an ISO timestamp
 */
export function shadowWindow(options: { now?: string; windowMs?: number } = {},): GradingWindow {
  const now = parseExpiryMs(options.now ?? new Date().toISOString(),) ?? Number.NaN;
  if (!Number.isFinite(now,)) { throw new Error("Invalid grading clock",); }
  const span = Math.min(Math.max(options.windowMs ?? MAX_WINDOW_MS, MIN_WINDOW_MS,), MAX_WINDOW_MS,);
  return { from: toDate(now - span,).toISOString(), to: toDate(now,).toISOString(), };
}

/**
 * Bounded collector over `generation_attempts`: visible aggregate columns only.
 * Provider/model, status, latency and reported tokens are usable; cost, profile,
 * tier, task type, surface and context band are NOT in this table and stay null.
 * @param db
 * @param options - clamped window and optional row cap
 * @returns normalized observations (unknown statuses are skipped)
 * @throws {Error} when the window is invalid
 */
export async function collectGenerationAttempts(
  db: Kysely<DB>,
  options: { window: GradingWindow; maxRows?: number },
): Promise<GradingObservation[]> {
  const from = parseExpiryMs(options.window.from,) ?? Number.NaN;
  const to = parseExpiryMs(options.window.to,) ?? Number.NaN;
  if (!Number.isFinite(from,) || !Number.isFinite(to,) || from > to) { throw new Error("Invalid collection window",); }
  const cap = Math.min(Math.max(Math.trunc(options.maxRows ?? MAX_ROWS,), 1,), MAX_ROWS,);
  const asSqlTime = (iso: string,) => iso.slice(0, 19,).replace("T", " ",);
  const rows = await db
    .selectFrom("generation_attempts",)
    .select([
      "provider",
      "model_id",
      "status",
      "generation_time_ms",
      "prompt_tokens",
      "completion_tokens",
      "error_message",
      "cancel_reason",
    ],)
    .where("created_at", ">=", asSqlTime(options.window.from,),)
    .where("created_at", "<=", asSqlTime(options.window.to,),)
    .orderBy("created_at", "desc",)
    .limit(cap,)
    .execute();

  const outcomes: Record<string, "ok" | "error"> = {
    completed: "ok",
    failed: "error",
    cancelled: "error",
    error: "error",
  };

  const observations: GradingObservation[] = [];
  for (const row of rows) {
    const outcome = outcomes[row.status];
    if (!outcome) { continue; }
    if (isLimitLabeledAttempt({ errorMessage: row.error_message, reason: row.cancel_reason, },)) { continue; }
    observations.push({
      provider: row.provider,
      model: row.model_id,
      outcome,
      latencyMs: row.generation_time_ms ?? null,
      inputTokens: row.prompt_tokens ?? null,
      outputTokens: row.completion_tokens ?? null,
      scenarioTags: [],
      pitfallTags: [],
      evidenceRefs: ["generation_attempts",],
    },);
  }

  return observations;
}

export interface RunGradingOptions extends GradeOptions {
  observations: readonly GradingObservation[];
  idempotencyKey: string;
  /** Previous row markers: a regrade writes a distinct row, never rewrites. */
  regradeOf?: RegradeMarkers;
  kind?: string;
  createdBy?: string | null;
}

export interface GradingRunResult {
  runId: string;
  created: boolean;
  stats: GradingStats;
}

interface ExistingRun {
  id: string;
  stats: string | null;
}

/**
 * Persist one run plus its characteristic rows in a single transaction.
 * A rerun with the same key returns the first run untouched.
 * @param db
 * @param options - observations, idempotency key and run metadata
 * @returns run id, whether it was created, and count-only stats
 * @throws {Error} when the key, window or rubric is invalid
 */
export async function runGradingShadow(db: Kysely<DB>, options: RunGradingOptions,): Promise<GradingRunResult> {
  if (text(options.idempotencyKey, MAX_REF_LENGTH,) === null) { throw new Error("Invalid idempotency key",); }
  const regraded = options.regradeOf ? nextRegradeMarkers(options.regradeOf,) : null;
  const rubricVersion = regraded?.rubricVersion ?? options.rubricVersion;
  const idempotencyKey = regraded?.idempotencyKey ?? options.idempotencyKey;
  const graded = gradeObservations(options.observations, { ...options, rubricVersion, },);
  const now = options.now ?? new Date().toISOString();
  const typed = db;
  const find = async (): Promise<ExistingRun | undefined> =>
    await typed.selectFrom("grading_runs",).select(["id", "stats_json as stats",],)
      .where("idempotency_key", "=", idempotencyKey,).executeTakeFirst();

  const existing = await find();
  if (existing) {
    const stats = safeJsonParse<GradingStats>(existing.stats ?? "{}",);
    if (!stats.ok) { throw new Error("Invalid stored grading stats",); }
    return { runId: existing.id, created: false, stats: stats.value, };
  }

  const runId = crypto.randomUUID();
  const stats = jsonStringifyOr(graded.stats,);
  try {
    await typed.transaction().execute(async (trx,) => {
      await trx.insertInto("grading_runs",).values({
        id: runId,
        kind: options.kind ?? "shadow",
        status: "completed",
        rubric_version: rubricVersion,
        filter_json: jsonStringifyOr({ from: options.windowStart, to: options.windowEnd, source: options.source, },),
        source_cursor_from: options.windowStart,
        source_cursor_to: options.windowEnd,
        idempotency_key: idempotencyKey,
        started_at: now,
        finished_at: now,
        stats_json: stats,
        created_at: now,
        created_by: options.createdBy ?? null,
      },).execute();

      // Chunked multi-row insert: hundreds of graded rows would otherwise
      // cost hundreds of sequential statements inside this transaction.
      const CHUNK = 200;
      for (let start = 0; start < graded.rows.length; start += CHUNK) {
        await trx.insertInto("model_characteristics",).values(
          graded.rows.slice(start, start + CHUNK,).map((row,) => ({ id: crypto.randomUUID(), ...row, })),
        ).execute();
      }
    },);
  } catch (error: unknown) {
    const raced = await find();
    if (raced) {
      const stats = safeJsonParse<GradingStats>(raced.stats ?? "{}",);
      if (!stats.ok) { throw new Error("Invalid stored grading stats",); }
      return { runId: raced.id, created: false, stats: stats.value, };
    }

    throw error;
  }

  return { runId, created: true, stats: graded.stats, };
}

/**
 * Convenience path for the disabled-by-default cron job.
 * @param db
 * @param options - rubric version plus optional clock, window and row cap
 * @returns run result, or the existing run on a deterministic rerun
 */
/**
 * Convenience path for the disabled-by-default cron job. With `previous`
 * markers it appends a distinct regrade run/shadow instead of touching the
 * earlier one.
 * @param db
 * @param options - rubric version, optional clock, window, cap and regrade markers
 * @returns run result, or the existing run on a deterministic rerun
 */
export async function runShadowGradingFromAttempts(
  db: Kysely<DB>,
  options: {
    rubricVersion: string;
    source?: string;
    now?: string;
    windowMs?: number;
    maxRows?: number;
    previous?: RegradeMarkers;
    generation?: number;
  },
): Promise<GradingRunResult> {
  const markers = options.previous ? nextRegradeMarkers(options.previous, options.generation,) : null;
  const rubricVersion = markers?.rubricVersion ?? options.rubricVersion;
  const source = options.source ?? "generation_attempts";
  const window = shadowWindow({ now: options.now, windowMs: options.windowMs, },);
  const observations = await collectGenerationAttempts(db, { window, maxRows: options.maxRows, },);
  return runGradingShadow(db, {
    observations,
    windowStart: window.from,
    windowEnd: window.to,
    rubricVersion,
    source,
    now: options.now,
    idempotencyKey: `shadow:${window.from}:${window.to}:${source}:${rubricVersion}`,
  },);
}
