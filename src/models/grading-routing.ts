// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only bridge from measured `model_rankings` rows into harness board
 * scores. Unknown/missing measurements are omitted (never coerced to 0) so
 * callers keep the neutral prior instead of a promotable verdict.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { jsonParseOr, } from "../utils";
import { parseModelIdentity, } from "./model-identity";
import { parseMetric, } from "./ranking-metric";
import { isRowExpired, } from "./ranking-resolver";
import { latestRankings, } from "./rankings";
import { MIN_SAMPLE_FLOOR, } from "./reaction-score";

/** Metrics that may influence routing, by canonical taxonomy name (no prompt/content). */
const ROUTING_METRICS: ReadonlySet<string> = new Set([
  "chat/reaction_rate",
  "assistant/completion_rate",
  "tool-use/tool_success_rate",
],);

/** One measured routing score (metadata only). */
export interface GradingRoutingScore {
  model: string;
  score: number;
  metric: string;
  sampleCount: number;
  published: boolean;
  source: "measured";
}

export interface LoadGradingBoardScoresOptions {
  scopeKey?: string;
  minSampleFloor?: number;
}

interface RankingMeta {
  published?: unknown;
  messages?: unknown;
  sample_count?: unknown;
  sampleCount?: unknown;
}

function parseMeta(meta: string,): RankingMeta | null {
  const parsed = jsonParseOr<unknown>(meta, null,);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed,)) { return null; }
  return parsed as RankingMeta;
}

function sampleCountOf(meta: RankingMeta,): number | undefined {
  for (const value of [meta.messages, meta.sample_count, meta.sampleCount,]) {
    if (typeof value === "number" && Number.isFinite(value,)) { return value; }
  }

  return undefined;
}

/**
 * Published/floor verdict. Unknown/missing meta is not promotable.
 * @param meta - parsed ranking meta
 * @param minSampleFloor - minimum sample count when published flag is absent/false
 */
function publishedVerdict(
  meta: RankingMeta | null,
  minSampleFloor: number,
): { published: boolean; sampleCount: number } | null {
  if (!meta) { return null; }
  const count = sampleCountOf(meta,) ?? 0;
  if (meta.published === true) { return { published: true, sampleCount: count, }; }
  // Unknown != promotable: only an explicit floor-meeting sample count qualifies.
  if (meta.published === false && count >= minSampleFloor) {
    return { published: false, sampleCount: count, };
  }

  if (meta.published === undefined && count >= minSampleFloor) {
    return { published: false, sampleCount: count, };
  }

  return null;
}

/**
 * Load latest published/measured grading rows as board scores.
 * @param db - read-only query handle
 * @param opts - scope/floor overrides
 * @returns model-keyed scores (model id and full subjectKey); missing/unknown omitted
 */
export async function loadGradingBoardScores(
  db: Kysely<DB>,
  opts: LoadGradingBoardScoresOptions = {},
): Promise<Map<string, number>> {
  const scopeKey = opts.scopeKey ?? "local";
  const minSampleFloor = opts.minSampleFloor ?? MIN_SAMPLE_FLOOR;
  const rows = await latestRankings(db, { scope: "instance", scopeKey, },);

  const byModel = new Map<string, { reaction?: number; rates: number[] }>();

  for (const row of rows) {
    const metric = parseMetric(row.metric,).canonical;
    if (!ROUTING_METRICS.has(metric,)) { continue; }
    if (row.basis !== "measured" || isRowExpired(row,)) { continue; }
    if (!Number.isFinite(row.value,)) { continue; }
    const verdict = publishedVerdict(parseMeta(row.meta,), minSampleFloor,);
    if (!verdict) { continue; }

    const score = Math.max(0, Math.min(1, row.value,),);
    const model = parseModelIdentity(row.subject_key,).model;
    if (!model) { continue; }

    let entry = byModel.get(model,);
    if (!entry) {
      entry = { rates: [], };
      byModel.set(model, entry,);
    }

    if (metric === "chat/reaction_rate") {
      entry.reaction = score;
    } else {
      entry.rates.push(score,);
    }
  }

  const out = new Map<string, number>();
  for (const [model, entry,] of byModel) {
    const score = entry.reaction ?? (entry.rates.length > 0
      ? entry.rates.reduce((sum, value,) => sum + value, 0,) / entry.rates.length
      : undefined);

    if (score === undefined || !Number.isFinite(score,)) { continue; }
    out.set(model, Math.max(0, Math.min(1, score,),),);
  }

  // Also key by full subjectKey for safety when a caller holds the raw key.
  for (const row of rows) {
    if (!ROUTING_METRICS.has(parseMetric(row.metric,).canonical,)) { continue; }
    if (row.basis !== "measured" || isRowExpired(row,)) { continue; }
    const model = parseModelIdentity(row.subject_key,).model;
    const score = out.get(model,);
    if (score !== undefined && row.subject_key && row.subject_key !== model) {
      out.set(row.subject_key, score,);
    }
  }

  return out;
}
