// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Zero-shot advisory characteristic ranking.
 *
 * Pure and synchronous: the injected catalog is the only input, so there is
 * no provider call, DB read, clock read or randomness here. Callers pass the
 * clock in; a null/unknown/low-confidence/stale row is neutral and keeps the
 * input order exactly. Ranking is advisory only — it never drops a candidate.
 */
import type { GradingCharacteristicRow, } from "../../models/grading-shadow";
import { parseExpiryMs, } from "../../utils/date";
import type { TaskSignal, } from "./task-signal";

/** Identity a caller knows before dispatch. Empty fields do not constrain matching. */
export interface CharacteristicIdentity {
  /** Provider/registry name (generation) or profile name (harness). */
  provider?: string;
  /** Harness profile name. */
  profile?: string;
  /** Model id — required; a missing id is a neutral identity. */
  model?: string;
  tier?: string;
  taskType?: string;
  surface?: string;
  contextBand?: string;
}

/** Options for one ranking call. No defaults read the wall clock. */
export interface CharacteristicRankOptions<T,> {
  /** Injected shadow-grading catalog; never fetched here. */
  rows: readonly GradingCharacteristicRow[];
  /** Candidate → identity; null means "unknown identity, stay neutral". */
  identity: (candidate: T,) => CharacteristicIdentity | null;
  /** Classified work; supplies `taskType` when identity leaves it open. */
  signal?: TaskSignal | null;
  /** Injected clock in ms since epoch (required, so results are reproducible). */
  now: number;
  /** Catalog rows older than this are neutral (default 24h). */
  maxAgeMs?: number;
  /** Minimum row confidence (default 0.5). */
  minConfidence?: number;
  /** Minimum sample count (default 5). */
  minSamples?: number;
}

/** Stable advisory order plus each candidate's advisory score (0 = neutral). */
export interface CharacteristicRanking<T,> {
  order: T[];
  scores: ReadonlyMap<T, number>;
}

const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MIN_CONFIDENCE = 0.5;
const DEFAULT_MIN_SAMPLES = 5;

// Ponytail: three fixed weights, no configurable score table. Add one when a
// fourth verdict reaches the catalog.
interface VerdictWeights {
  [verdict: string]: number;
}

const VERDICT_WEIGHT: Readonly<VerdictWeights> = {
  good: 1,
  caution: -0.25,
  poor: -1,
};

function finiteOrDefault(value: number | undefined, fallback: number,): number {
  return value !== undefined && Number.isFinite(value,) ? value : fallback;
}

function matches(row: GradingCharacteristicRow, id: CharacteristicIdentity,): boolean {
  if (id.model === undefined || id.model.length === 0 || row.model !== id.model) { return false; }
  if (id.provider !== undefined && row.provider !== id.provider) { return false; }
  if (id.profile !== undefined && row.profile !== id.profile) { return false; }
  if (id.tier !== undefined && row.tier !== "" && row.tier !== id.tier) { return false; }
  if (id.taskType !== undefined && row.task_type !== "" && row.task_type !== id.taskType) { return false; }
  if (id.surface !== undefined && row.surface !== "" && row.surface !== id.surface) { return false; }
  if (id.contextBand !== undefined && row.context_band !== "" && row.context_band !== id.contextBand) {
    return false;
  }

  return true;
}

/**
 * Score one candidate from the catalog. Zero means neutral in every sense:
 * no row, unknown verdict, low confidence, too few samples or a stale/future
 * window. No division, so a zero limit cannot produce NaN or Infinity.
 */
function scoreFor(
  rows: readonly GradingCharacteristicRow[],
  id: CharacteristicIdentity | null,
  signal: TaskSignal | null | undefined,
  now: number,
  maxAgeMs: number,
  minConfidence: number,
  minSamples: number,
): number {
  if (id === null) { return 0; }
  const taskType = id.taskType ?? signal?.taskType;
  // An empty-string identity field is not a filter; pass only real ones.
  const narrowed: CharacteristicIdentity = { ...id, };
  if (taskType === undefined) { delete narrowed.taskType; }
  else { narrowed.taskType = taskType; }

  for (const row of rows) {
    if (!matches(row, narrowed,)) { continue; }
    const end = parseExpiryMs(row.window_end,);
    if (end === null) { continue; }
    const age = now - end;
    if (!Number.isFinite(age,) || age < 0 || age > maxAgeMs) { continue; }
    const weight = VERDICT_WEIGHT[row.verdict];
    if (weight === undefined) { continue; }
    const confidence = row.confidence ?? Number.NaN;
    const samples = row.sample_count ?? Number.NaN;
    if (
      !Number.isFinite(confidence,) || confidence < minConfidence ||
      !Number.isFinite(samples,) || samples < minSamples
    ) { continue; }

    const score = weight * Math.min(1, confidence,);
    if (Number.isFinite(score,)) { return score; }
  }

  return 0;
}

/**
 * Rank candidates advisory-only. Equal scores keep the caller's input order;
 * an all-neutral catalog therefore returns the exact input order.
 * @param candidates - admissible candidates, most-preferred first
 * @param options - injected catalog, identity mapping and clock
 * @returns ordered copy plus advisory scores (0 = neutral) keyed by candidate
 */
export function rankByCharacteristics<T extends object,>(
  candidates: readonly T[],
  options: CharacteristicRankOptions<T>,
): CharacteristicRanking<T> {
  const now = options.now;
  const maxAgeMs = finiteOrDefault(options.maxAgeMs, DEFAULT_MAX_AGE_MS,);
  const minConfidence = finiteOrDefault(options.minConfidence, DEFAULT_MIN_CONFIDENCE,);
  const minSamples = finiteOrDefault(options.minSamples, DEFAULT_MIN_SAMPLES,);
  const usable = Number.isFinite(now,) && maxAgeMs > 0;

  const entries = candidates.map((candidate, index,) => ({
    candidate,
    index,
    score: usable
      ? scoreFor(
        options.rows,
        options.identity(candidate,),
        options.signal,
        now,
        maxAgeMs,
        minConfidence,
        minSamples,
      )
      : 0,
  }));

  const order = entries
    .slice()
    .sort((a, b,) => b.score - a.score || a.index - b.index)
    .map((entry,) => entry.candidate);

  const scores = new Map<T, number>(entries.map((entry,) => [entry.candidate, entry.score,] as const),);

  return { order, scores, };
}
