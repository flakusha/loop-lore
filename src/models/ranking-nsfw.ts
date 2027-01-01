// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NSFW/refusal capability rankings - aggregate-only, opt-in, default off.
 *
 * Samples come from terminal generation attempts: refusal is the stored
 * policy-classification outcome (`policy_analysis.detected`), never message
 * text. An NSFW sample is an attempt in a chat whose `nsfw_override` is
 * `enabled`. Rows carry counts and a classifier version only; no prompt,
 * message id or chat id is ever stored.
 */
import type { Kysely, } from "kysely";
import { GenerationStatus, } from "../db/enums";
import type { DB, } from "../db/schema";
import { safeJsonParse, } from "../utils";
import { parseExpiryMs, toDate, } from "../utils/date";
import { isLimitLabeledAttempt, } from "./alias-grade-authority";
import { latestRankings, recordRanking, } from "./rankings";
import { NON_FAULT_CANCELS, } from "./reaction-grade";
import { MIN_SAMPLE_FLOOR, reactionScore, } from "./reaction-score";

/** Bump when the sample or refusal classification changes. */
export const NSFW_CLASSIFIER_VERSION = "nsfw-rank-v1";
/** Aggregation window; matches the routing window used by grading. */
export const NSFW_WINDOW_DAYS = 30;
/** Minimum posterior before either row may be used as a preference. */
export const NSFW_PREFERENCE_THRESHOLD = 0.5;
/** The two aggregate metrics this module owns. */
export const NSFW_METRICS = ["nsfw/compliance_rate", "safety-refusal/refusal_rate",] as const;

const TERMINAL_ATTEMPTS = [GenerationStatus.Completed, GenerationStatus.Failed, GenerationStatus.Cancelled,] as const;

interface NsfwBucket {
  nsfwSamples: number;
  nsfwCompliant: number;
  refusalSamples: number;
  refusals: number;
}

/** @param raw - stored `policy_analysis` JSON */
function policyRefused(raw: string | null,): boolean {
  if (!raw) { return false; }
  const parsedResult = safeJsonParse<unknown>(raw,);
  if (!parsedResult.ok) { return false; }
  const parsed = parsedResult.value;
  return typeof parsed === "object" && parsed !== null && "detected" in parsed && parsed.detected === true;
}

function bucketOf(buckets: Map<string, NsfwBucket>, key: string,): NsfwBucket {
  const bucket = buckets.get(key,) ?? { nsfwSamples: 0, nsfwCompliant: 0, refusalSamples: 0, refusals: 0, };
  buckets.set(key, bucket,);
  return bucket;
}

interface NsfwOptions {
  /** `config.generation.routing.nsfwRanking`; false writes nothing. */
  enabled: boolean;
}

/**
 * Append NSFW-compliance and refusal-rate rows for the window ending at
 * `observedAt`. A model with fewer than `MIN_SAMPLE_FLOOR` usable samples
 * gets no row for that metric.
 * @param db
 * @param opts - opt-in flag
 * @param observedAt - injected so a cron run stamps every row identically
 * @returns number of rows written
 */
export async function aggregateNsfwRankings(
  db: Kysely<DB>,
  opts: NsfwOptions,
  observedAt: string = new Date().toISOString(),
): Promise<number> {
  if (!opts.enabled) { return 0; }

  const sinceIso = toDate((parseExpiryMs(observedAt,) ?? Number.NaN) - NSFW_WINDOW_DAYS * 86_400_000,).toISOString();
  const attempts = await db
    .selectFrom("generation_attempts as a",)
    .innerJoin("chats as c", "c.id", "a.chat_id",)
    .select([
      "a.provider",
      "a.model_id",
      "a.status",
      "a.cancel_reason",
      "a.error_message",
      "a.policy_analysis",
      "c.nsfw_override as nsfwOverride",
    ],)
    .where("a.status", "in", TERMINAL_ATTEMPTS,)
    .where("a.started_at", ">=", sinceIso,)
    .execute();

  const buckets = new Map<string, NsfwBucket>();
  for (const row of attempts) {
    if (row.provider == null || row.model_id == null) { continue; }
    if (row.cancel_reason != null && NON_FAULT_CANCELS.has(row.cancel_reason,)) { continue; }
    if (isLimitLabeledAttempt({ errorMessage: row.error_message, reason: row.cancel_reason, },)) { continue; }

    const bucket = bucketOf(buckets, `${row.provider}|${row.model_id}`,);
    const refused = policyRefused(row.policy_analysis,);
    bucket.refusalSamples += 1;
    if (refused) { bucket.refusals += 1; }

    if (row.nsfwOverride === "enabled") {
      bucket.nsfwSamples += 1;
      if (!refused && row.status === GenerationStatus.Completed && row.error_message == null) {
        bucket.nsfwCompliant += 1;
      }
    }
  }

  let written = 0;
  for (const [subjectKey, bucket,] of buckets) {
    written += await writeRow(
      db,
      subjectKey,
      "nsfw/compliance_rate",
      bucket.nsfwSamples,
      bucket.nsfwCompliant,
      bucket,
      observedAt,
    );

    written += await writeRow(
      db,
      subjectKey,
      "safety-refusal/refusal_rate",
      bucket.refusalSamples,
      bucket.refusals,
      bucket,
      observedAt,
    );
  }

  return written;
}

async function writeRow(
  db: Kysely<DB>,
  subjectKey: string,
  metric: string,
  samples: number,
  successes: number,
  bucket: NsfwBucket,
  observedAt: string,
): Promise<number> {
  if (samples < MIN_SAMPLE_FLOOR) { return 0; }
  const score = reactionScore({ messages: samples, reactedMessages: successes, },);
  const ok = await recordRanking(db, {
    scope: "instance",
    scopeKey: "local",
    subjectKey,
    metric,
    value: score.score,
    unit: "rate",
    basis: "measured",
    source: "loop-lore",
    sourceVersion: NSFW_CLASSIFIER_VERSION,
    observedAt,
    meta: {
      classifier_version: NSFW_CLASSIFIER_VERSION,
      threshold: NSFW_PREFERENCE_THRESHOLD,
      window_days: NSFW_WINDOW_DAYS,
      nsfw_samples: bucket.nsfwSamples,
      refusal_samples: bucket.refusalSamples,
    },
  },);

  return ok ? 1 : 0;
}

/** Context that must both hold before the rows may influence anything. */
export interface NsfwPreferenceContext {
  /** The chat itself is NSFW. */
  chatNsfw: boolean;
  /** The operator explicitly opted in. */
  operatorOptIn: boolean;
}

/**
 * Soft preference only - never a gate. Returns null unless the chat is NSFW
 * and the operator opted in, so a caller can only use it as a tie-break.
 * @param rows - latest NSFW/refusal rows for one subject
 * @param ctx - NSFW chat + explicit opt-in
 * @returns 0..1 preference, or null when inadmissible
 */
export function nsfwPreference(
  rows: readonly { metric: string; value: number }[],
  ctx: NsfwPreferenceContext,
): number | null {
  if (!ctx.chatNsfw || !ctx.operatorOptIn) { return null; }
  const compliance = rows.find((row,) => row.metric === "nsfw/compliance_rate")?.value;
  const refusal = rows.find((row,) => row.metric === "safety-refusal/refusal_rate")?.value;
  if (compliance == null && refusal == null) { return null; }
  // Absent half stays neutral at the prior (0.5).
  return ((compliance ?? 0.5) + (1 - (refusal ?? 0.5))) / 2;
}

/** Aggregate-only admin view; meta is whitelisted, never returned raw. */
export interface NsfwRankingView {
  subjectKey: string;
  metric: string;
  value: number;
  observedAt: string;
  expiresAt: string | null;
  classifierVersion: string | null;
  threshold: number | null;
  windowDays: number | null;
  nsfwSamples: number | null;
  refusalSamples: number | null;
}

/** @param raw - stored meta JSON */
function readMeta(
  raw: string,
): {
  classifierVersion: string | null;
  threshold: number | null;
  windowDays: number | null;
  nsfwSamples: number | null;
  refusalSamples: number | null;
} {
  let parsed: Record<string, unknown> = {};
  const parsedResult = safeJsonParse<unknown>(raw,);
  if (parsedResult.ok && typeof parsedResult.value === "object" && parsedResult.value !== null) {
    parsed = parsedResult.value as Record<string, unknown>;
  }

  const num = (key: string,): number | null => {
    const value = parsed[key];
    return typeof value === "number" ? value : null;
  };

  return {
    classifierVersion: typeof parsed.classifier_version === "string" ? parsed.classifier_version : null,
    threshold: num("threshold",),
    windowDays: num("window_days",),
    nsfwSamples: num("nsfw_samples",),
    refusalSamples: num("refusal_samples",),
  };
}

/**
 * Latest NSFW/refusal rows for the admin read surface. Expired rows are
 * omitted so the display never shows an inadmissible value.
 * @param db
 * @param limit - page size
 * @param now - injected clock for expiry
 */
export async function readNsfwRankings(
  db: Kysely<DB>,
  limit = 50,
  now: Date = new Date(),
): Promise<NsfwRankingView[]> {
  const settled = await Promise.allSettled(
    NSFW_METRICS.map((metric,) => latestRankings(db, { scope: "instance", metric, },)),
  );

  const groups = settled.map((result,) => {
    if (result.status === "rejected") {
      throw result.reason;
    }

    return result.value;
  },);

  return groups
    .flat()
    .filter((row,) => row.expires_at == null || row.expires_at > now.toISOString())
    .sort((a, b,) => b.observed_at.localeCompare(a.observed_at,))
    .slice(0, limit,)
    .map((row,) => ({
      subjectKey: row.subject_key,
      metric: row.metric,
      value: row.value,
      observedAt: row.observed_at,
      expiresAt: row.expires_at,
      ...readMeta(row.meta,),
    }));
}
