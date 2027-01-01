// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Daily cron catch-up after boot recovery. A daily job missed while the
 * process was down runs once on boot when its durable last-success marker is
 * absent or from an earlier calendar day. Concurrent boots claim the row
 * atomically before running, so at most one executes; normal scheduled runs
 * record the last-success marker on success.
 */
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { featuresForOpts, } from "../features/surface";
import type { FeatureSurface, } from "../features/surface";
import type { Logger, } from "../logger/types";
import { toDate, } from "../utils/date";
import type { CronJobDef, } from "./types";

const DAY_MS = 86_400_000;

function dayStartIso(nowMs: number,): string {
  return toDate(Math.floor(nowMs / DAY_MS,) * DAY_MS,).toISOString();
}

/**
 * Record a daily catch-up job's successful run timestamp (upsert).
 * @param database
 * @param name - job name
 * @param nowMs - defaults to Date.now()
 * @returns Promise<void>
 */
export async function recordJobSuccess(
  database: Kysely<DB>,
  name: string,
  nowMs: number = Date.now(),
): Promise<void> {
  const iso = toDate(nowMs,).toISOString();
  await database
    .insertInto("cron_job_state",)
    .values({ name, last_success_at: iso, claimed_at: null, },)
    .onConflict((oc,) => oc.column("name",).doUpdateSet({ last_success_at: iso, claimed_at: null, },))
    .execute();
}

async function claimCatchUpJob(
  database: Kysely<DB>,
  name: string,
  nowMs: number,
): Promise<{ claimed: boolean; previousSuccess: string | null }> {
  await database
    .insertInto("cron_job_state",)
    .values({ name, last_success_at: null, claimed_at: null, },)
    .onConflict((oc,) => oc.column("name",).doNothing())
    .execute();

  const row = await database
    .selectFrom("cron_job_state",)
    .select(["last_success_at", "claimed_at",],)
    .where("name", "=", name,)
    .executeTakeFirst();

  const previousSuccess = row?.last_success_at ?? null;
  const previousClaim = row?.claimed_at ?? null;
  const dayStart = dayStartIso(nowMs,);
  if (previousSuccess !== null && previousSuccess >= dayStart) {
    return { claimed: false, previousSuccess, };
  }

  if (previousClaim !== null && previousClaim >= dayStart) {
    return { claimed: false, previousSuccess, };
  }

  const claimedIso = toDate(nowMs,).toISOString();
  const result = previousClaim === null
    ? await database
      .updateTable("cron_job_state",)
      .set({ claimed_at: claimedIso, },)
      .where("name", "=", name,)
      .where("claimed_at", "is", null,)
      .executeTakeFirst()
    : await database
      .updateTable("cron_job_state",)
      .set({ claimed_at: claimedIso, },)
      .where("name", "=", name,)
      .where("claimed_at", "=", previousClaim,)
      .executeTakeFirst();

  const changed = Number((result as unknown as { numUpdatedRows?: number | bigint } | undefined)?.numUpdatedRows ?? 0,);
  return { claimed: changed === 1, previousSuccess, };
}

export interface CatchUpResult {
  ran: string[];
  skipped: string[];
  failed: string[];
}

/**
 * Run missed daily catch-up jobs once on boot. Failures leave the old
 * last-success marker intact so a later day's boot retries; other jobs still
 * run.
 * @param opts
 * @param opts.database
 * @param opts.jobs - full catalog; only `catchUp: true` jobs are considered
 * @param opts.now
 * @returns names ran/skipped/failed
 */
export async function runCronCatchUp({
  database,
  config,
  features,
  logger,
  jobs,
  now = Date.now(),
}: {
  database: Kysely<DB>;
  config: Config;
  features?: FeatureSurface;
  logger: Logger;
  jobs: CronJobDef[];
  now?: number;
},): Promise<CatchUpResult> {
  const resolvedFeatures = featuresForOpts({ config, features, },);
  const log = logger.child({ module: "cron-catch-up", },);
  const result: CatchUpResult = { ran: [], skipped: [], failed: [], };
  for (const job of jobs) {
    if (job.catchUp !== true) { continue; }
    const claim = await claimCatchUpJob(database, job.name, now,);
    if (!claim.claimed) {
      result.skipped.push(job.name,);
      continue;
    }

    try {
      await job.run({
        database,
        config,
        features: resolvedFeatures,
        logger: logger.child({ module: `cron:${job.name}`, },),
      },);

      await recordJobSuccess(database, job.name, now,);
      result.ran.push(job.name,);
    } catch (error) {
      result.failed.push(job.name,);
      log.warn("daily catch-up job failed; next day's boot will retry", {
        job: job.name,
        error: String(error,),
      },);
    }
  }

  return result;
}
