// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 380
// Cohesive model-grading aggregator: reactions, completions and regrades share one scoring contract.

/**
 * Reaction Grading — periodic aggregation of message reactions into
 * per-model `model_rankings` rows.
 *
 * G = assistant messages with non-null model_id + provider (the filter
 * also excludes carried/split/merged copies, which drop attribution).
 * R = distinct messages with ≥1 positive reaction. Score = Beta-Binomial
 * posterior mean; below the sample floor the row still appends with
 * `published: false` so the UI shows "unranked — N samples".
 * Completion grades append `completion_rate` (generation attempts) and
 * `tool_success_rate` (harness calls) from status/cancel/error-category
 * fields — never transcript text.
 */
import type { Kysely, } from "kysely";
import { CancelReason, GenerationStatus, } from "../db/enums";
import type { DB, } from "../db/schema";
import { HARNESS_RESULTS, } from "../harness/types-wire";
import { getLogger, } from "../logger";
import { isLimitLabeledAttempt, nextRegradeMarkers, type RegradeMarkers, } from "./alias-grade-authority";
import { recordRanking, } from "./rankings";
import {
  DEFAULT_POSITIVE_EMOJI,
  isPositiveReaction,
  MAX_REACTOR_SHARE,
  MIN_DISTINCT_REACTORS,
  MIN_SAMPLE_FLOOR,
  reactionScore,
} from "./reaction-score";

interface CappedReactions {
  reacted: number;
  distinct: number;
  maxShare: number;
}

/**
 * Cap each account's contribution so one user cannot own a grade.
 * @param perUser - positively reacted message counts by user id
 */
function cappedReactions(perUser: ReadonlyMap<string, number>,): CappedReactions {
  let cap = Number.POSITIVE_INFINITY;
  let reacted = [...perUser.values(),].reduce((sum, count,) => sum + count, 0,);
  let largest = Math.max(0, ...perUser.values(),);
  while (reacted > 0 && largest > MAX_REACTOR_SHARE * reacted) {
    const next = Math.max(1, Math.floor(MAX_REACTOR_SHARE * reacted,),);
    if (next === cap) { break; }
    cap = next;
    reacted = 0;
    largest = 0;
    for (const count of perUser.values()) {
      const contribution = Math.min(count, cap,);
      reacted += contribution;
      largest = Math.max(largest, contribution,);
    }
  }

  return { reacted, distinct: perUser.size, maxShare: reacted === 0 ? 0 : largest / reacted, };
}

/**
 * Aggregate reactions per (provider, model_id) and append
 * `metric='reaction_rate'` rows (`scope='instance'`, `basis='measured'`).
 * Recomputation appends a new row per model — history is the
 * accumulating evidence.
 * @param db
 * @param observedAt - injected so one cron run stamps every metric identically
 * @returns number of models graded
 */
export async function gradeModelsFromReactions(
  db: Kysely<DB>,
  observedAt: string = new Date().toISOString(),
): Promise<number> {
  // Denominator: live-generation assistant messages only.
  const denominators = await db
    .selectFrom("messages",)
    .select(["provider", "model_id", db.fn.countAll<number>().as("messages",),],)
    .where("role", "=", "assistant",)
    .where("model_id", "is not", null,)
    .where("provider", "is not", null,)
    .where("visibility", "=", "visible",)
    .where("status", "=", "confirmed",)
    .groupBy(["provider", "model_id",],)
    .execute();

  // Numerator: distinct messages with ≥1 positive reaction.
  // Valence is applied in JS (emoji is free text; no index) over the
  // small reacted subset, not over all messages.
  const reacted = await db
    .selectFrom("message_reactions as r",)
    .innerJoin("messages as m", "m.id", "r.message_id",)
    .select(["m.provider", "m.model_id", "r.message_id", "r.emoji", "r.user_id",],)
    .where("m.role", "=", "assistant",)
    .where("m.model_id", "is not", null,)
    .where("m.provider", "is not", null,)
    .where("m.visibility", "=", "visible",)
    .where("m.status", "=", "confirmed",)
    .execute();

  // One user's reactions are one account, however many messages they touch.
  const positiveByModel = new Map<string, Map<string, Set<string>>>();
  for (const row of reacted) {
    if (!isPositiveReaction(row.emoji, DEFAULT_POSITIVE_EMOJI,)) { continue; }
    const key = `${row.provider}|${row.model_id}`;
    let byUser = positiveByModel.get(key,);
    if (!byUser) {
      byUser = new Map<string, Set<string>>();
      positiveByModel.set(key, byUser,);
    }

    let messages = byUser.get(row.user_id,);
    if (!messages) {
      messages = new Set<string>();
      byUser.set(row.user_id, messages,);
    }

    messages.add(row.message_id,);
  }

  let graded = 0;
  for (const row of denominators) {
    if (row.provider == null || row.model_id == null) { continue; }
    const key = `${row.provider}|${row.model_id}`;
    const perUser = positiveByModel.get(key,);
    const tally = cappedReactions(
      new Map(
        [...(perUser ?? new Map<string, Set<string>>()),].map(([user, messages,],) => [user, messages.size,]),
      ),
    );
    const score = reactionScore({ messages: Number(row.messages,), reactedMessages: tally.reacted, },);
    // ponytail: instance scope key; per-install identity when the
    // instance-id convention lands.
    await recordRanking(db, {
      scope: "instance",
      scopeKey: "local",
      subjectKey: key,
      metric: "reaction_rate",
      value: score.score,
      unit: "rate",
      basis: "measured",
      source: "loop-lore",
      observedAt,
      meta: {
        messages: Number(row.messages,),
        reacted_messages: tally.reacted,
        distinct_reactors: tally.distinct,
        max_user_share: tally.maxShare,
        max_user_share_cap: MAX_REACTOR_SHARE,
        std_error: score.stdError,
        published: score.published && tally.distinct >= MIN_DISTINCT_REACTORS,
        sample_floor: MIN_SAMPLE_FLOOR,
        method: "beta-binomial",
        prior_alpha: 1,
        prior_beta: 9,
      },
    },);

    graded++;
  }

  getLogger().child({ module: "reaction-grade", },).info("reaction grading complete", { graded, },);
  return graded;
}

/** Terminal outcomes only; in-flight attempts carry no grade evidence. */
const TERMINAL_ATTEMPTS = [GenerationStatus.Completed, GenerationStatus.Failed, GenerationStatus.Cancelled,] as const;
/** A user or chat-switch cancel says nothing about model quality. */
const NON_FAULT_CANCELS: ReadonlySet<string> = new Set<string>([CancelReason.UserCancel, CancelReason.ChatSwitch,],);

interface GradeBucket {
  samples: number;
  successes: number;
}

/**
 * @param buckets
 * @param key
 * @param success
 */
function addSample(buckets: Map<string, GradeBucket>, key: string, success: boolean,): void {
  const bucket = buckets.get(key,) ?? { samples: 0, successes: 0, };
  bucket.samples += 1;
  if (success) { bucket.successes += 1; }
  buckets.set(key, bucket,);
}

interface CompletionGrades {
  completions: Map<string, GradeBucket>;
  tools: Map<string, GradeBucket>;
  excluded: number;
}

/**
 * Collect status-only grades. 429/quota/rate/token-cap labels and non-fault
 * cancels never enter a quality bucket; raw error text is never retained.
 * @param db
 * @returns attempt and harness-call buckets plus the exclusion count
 */
async function collectCompletionGrades(db: Kysely<DB>,): Promise<CompletionGrades> {
  const attempts = await db
    .selectFrom("generation_attempts",)
    .select(["provider", "model_id", "status", "error_message", "cancel_reason",],)
    .where("status", "in", TERMINAL_ATTEMPTS,)
    .execute();

  const completions = new Map<string, GradeBucket>();
  let excluded = 0;
  for (const row of attempts) {
    if (row.provider == null || row.model_id == null) { continue; }
    if (row.cancel_reason != null && NON_FAULT_CANCELS.has(row.cancel_reason,)) { continue; }
    if (isLimitLabeledAttempt({ errorMessage: row.error_message, reason: row.cancel_reason, },)) {
      excluded += 1;
      continue;
    }

    const success = row.status === GenerationStatus.Completed && row.error_message == null;
    addSample(completions, `${row.provider}|${row.model_id}`, success,);
  }

  const calls = await db
    .selectFrom("harness_calls as c",)
    .innerJoin("harness_runs as r", "r.id", "c.run_id",)
    .select([
      "c.status as status",
      "c.error_category as errorCategory",
      "c.error as error",
      "c.model as model",
      "r.model as runModel",
    ],)
    .where("c.status", "in", HARNESS_RESULTS,)
    .execute();

  const tools = new Map<string, GradeBucket>();
  for (const row of calls) {
    if (isLimitLabeledAttempt({ errorMessage: row.error, reason: row.errorCategory, },)) {
      excluded += 1;
      continue;
    }

    const model = row.model ?? row.runModel;
    if (model == null) { continue; }
    addSample(tools, model, row.status === "ok" && row.errorCategory == null,);
  }

  return { completions, tools, excluded, };
}

/**
 * @param db
 * @param buckets
 * @param opts
 * @returns number of rows written
 */
async function recordCompletionGrade(
  db: Kysely<DB>,
  buckets: Map<string, GradeBucket>,
  opts: { metric: string; scopeKey: string; observedAt: string; limitExcluded?: boolean; markers?: RegradeMarkers },
): Promise<number> {
  let graded = 0;
  for (const [key, bucket,] of buckets) {
    const score = reactionScore({ messages: bucket.samples, reactedMessages: bucket.successes, },);
    const meta: Record<string, unknown> = {
      samples: bucket.samples,
      successes: bucket.successes,
      std_error: score.stdError,
      published: opts.limitExcluded === true ? false : score.published,
      limit_excluded: opts.limitExcluded === true,
      sample_floor: MIN_SAMPLE_FLOOR,
      method: "beta-binomial",
      prior_alpha: 1,
      prior_beta: 9,
    };

    if (opts.markers) { meta.idempotency_key = opts.markers.idempotencyKey; }
    const written = await recordRanking(db, {
      scope: "instance",
      scopeKey: opts.scopeKey,
      subjectKey: key,
      metric: opts.metric,
      value: score.score,
      unit: "rate",
      basis: "measured",
      source: "loop-lore",
      sourceVersion: opts.markers?.rubricVersion ?? null,
      observedAt: opts.observedAt,
      meta,
    },);

    if (written) { graded++; }
  }

  return graded;
}

/**
 * Append completion and tool-success metrics from status fields only: never
 * error text, prompts or transcript content. Both metrics use the same
 * Beta-Binomial shrinkage and sample floor as reaction grading, and
 * `recordRanking` makes a re-run with the same timestamp a no-op.
 * @param db
 * @param observedAt - injected so a cron run stamps every metric identically
 * @returns number of rows written
 */
export async function gradeModelsFromCompletions(
  db: Kysely<DB>,
  observedAt: string = new Date().toISOString(),
): Promise<number> {
  const attempts = await db
    .selectFrom("generation_attempts",)
    .select(["provider", "model_id", "status", "error_message", "cancel_reason",],)
    .where("status", "in", TERMINAL_ATTEMPTS,)
    .execute();

  const completions = new Map<string, GradeBucket>();
  const limitedCompletions = new Map<string, GradeBucket>();
  for (const row of attempts) {
    if (row.provider == null || row.model_id == null) { continue; }
    if (row.cancel_reason != null && NON_FAULT_CANCELS.has(row.cancel_reason,)) { continue; }
    const key = `${row.provider}|${row.model_id}`;
    if (isLimitLabeledAttempt({ errorMessage: row.error_message, },)) {
      addSample(limitedCompletions, key, false,);
      continue;
    }

    const success = row.status === GenerationStatus.Completed && row.error_message == null;
    addSample(completions, key, success,);
  }

  const calls = await db
    .selectFrom("harness_calls as c",)
    .innerJoin("harness_runs as r", "r.id", "c.run_id",)
    .select(["c.status as status", "c.error_category as errorCategory", "c.model as model", "r.model as runModel",],)
    .where("c.status", "in", HARNESS_RESULTS,)
    .execute();

  const tools = new Map<string, GradeBucket>();
  const limitedTools = new Map<string, GradeBucket>();
  for (const row of calls) {
    const model = row.model ?? row.runModel;
    if (model == null) { continue; }
    if (isLimitLabeledAttempt({ reason: row.errorCategory, },)) {
      addSample(limitedTools, model, false,);
      continue;
    }

    addSample(tools, model, row.status === "ok" && row.errorCategory == null,);
  }

  const completionRows = await recordCompletionGrade(db, completions, {
    metric: "completion_rate",
    scopeKey: "local",
    observedAt,
  },);

  const toolRows = await recordCompletionGrade(db, tools, {
    metric: "tool_success_rate",
    scopeKey: "harness",
    observedAt,
  },);

  const excludedCompletions = await recordCompletionGrade(db, limitedCompletions, {
    metric: "completion_rate_limit_excluded",
    scopeKey: "local",
    observedAt,
    limitExcluded: true,
  },);

  const excludedTools = await recordCompletionGrade(db, limitedTools, {
    metric: "tool_success_rate_limit_excluded",
    scopeKey: "harness",
    observedAt,
    limitExcluded: true,
  },);

  const graded = completionRows + toolRows + excludedCompletions + excludedTools;
  getLogger().child({ module: "completion-grade", },).info("completion grading complete", { graded, },);
  return graded;
}

export interface CompletionRegradeResult {
  rows: number;
  excluded: number;
  markers: RegradeMarkers;
}

/**
 * Regrade after excluding 429/quota-labeled attempts. Writes new rows with
 * distinct rubric/key markers at a fresh observed timestamp; old rows are
 * never mutated, so measured-grade routing keeps its full history.
 * @param db
 * @param options - previous markers, fresh observedAt and regrade generation
 * @returns rows appended, attempts excluded and the new markers
 */
export async function regradeModelsFromCompletions(
  db: Kysely<DB>,
  options: { previous: RegradeMarkers; observedAt: string; generation?: number },
): Promise<CompletionRegradeResult> {
  const markers = nextRegradeMarkers(options.previous, options.generation,);
  const grades = await collectCompletionGrades(db,);
  const completionRows = await recordCompletionGrade(db, grades.completions, {
    metric: "completion_rate",
    scopeKey: "local",
    observedAt: options.observedAt,
    markers,
  },);

  const toolRows = await recordCompletionGrade(db, grades.tools, {
    metric: "tool_success_rate",
    scopeKey: "harness",
    observedAt: options.observedAt,
    markers,
  },);

  return { rows: completionRows + toolRows, excluded: grades.excluded, markers, };
}
