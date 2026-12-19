// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Persisted last-success markers for registry catch-up (`catchUpMs`) jobs,
 * on the `maintenance_state` table. Split out of `registry.ts` (size gate).
 * Jobs carrying `catchUp: true` are owned by the claim-based daily path in
 * `catch-up.ts` instead — `Scheduler.catchUp` skips them so a both-flag job
 * replays exactly once per boot window.
 */
import type { Db, } from "../db";
import type { Logger, } from "../logger/types";
import { parseExpiryMs, } from "../utils/date";
import type { JobContext, } from "./types";

/** The slice of a live job the marker helpers read. */
interface MarkerJob {
  def: { name: string; catchUpMs?: number };
  lastRunAt: string | null;
}

/**
 * Persisted last-success time for a catch-up job.
 * @param database - Kysely handle
 * @param jobName - stable job name
 * @returns ISO timestamp, or null when the job never succeeded.
 */
async function readMaintenanceSuccess(database: Db, jobName: string,): Promise<string | null> {
  const row = await database
    .selectFrom("maintenance_state",)
    .select("last_success_at",)
    .where("job_name", "=", jobName,)
    .executeTakeFirst();

  return row?.last_success_at ?? null;
}

/**
 * Upsert the last-success marker. Only called after a run succeeded, so a
 * failed catch-up is retried on the next boot instead of being swallowed.
 * @param database - Kysely handle
 * @param jobName - stable job name
 * @param at - ISO completion timestamp
 */
async function recordMaintenanceSuccess(database: Db, jobName: string, at: string,): Promise<void> {
  await database
    .insertInto("maintenance_state",)
    .values({ job_name: jobName, last_success_at: at, },)
    .onConflict((oc,) => oc.column("job_name",).doUpdateSet({ last_success_at: at, updated_at: at, },))
    .execute();
}

/**
 * Whether a catch-up job missed its window: no marker yet, or the last success
 * is at least one `catchUpMs` old. An unreadable marker is treated as fresh
 * (skip) so a DB hiccup cannot stack replays.
 * @param job - live job with a `catchUpMs` window
 * @param database - Kysely handle
 * @param logger - scheduler logger
 * @returns true when the job should be replayed now.
 */
export async function isCatchUpStale(job: MarkerJob, database: Db, logger: Logger,): Promise<boolean> {
  let last: string | null;
  try {
    last = await readMaintenanceSuccess(database, job.def.name,);
  } catch (error: unknown) {
    logger.warn(`cron catch-up marker read failed: ${job.def.name}`, { module: "cron", error: String(error,), },);
    return false;
  }

  if (last === null) { return true; }
  const lastMs = parseExpiryMs(last,);
  return lastMs === null || Date.now() - lastMs >= (job.def.catchUpMs ?? 0);
}

/**
 * Persist the success marker for a catch-up job. Best-effort: a marker write
 * failure is logged, never reported as a failed maintenance run.
 * @param job - live job that just succeeded
 * @param ctx - run context (logger)
 * @param database - Kysely handle
 */
export async function recordCatchUpSuccess(job: MarkerJob, ctx: JobContext, database: Db,): Promise<void> {
  if (job.def.catchUpMs === undefined || job.lastRunAt === null) { return; }
  try {
    await recordMaintenanceSuccess(database, job.def.name, job.lastRunAt,);
  } catch (error: unknown) {
    ctx.logger.warn(`cron catch-up marker write failed: ${job.def.name}`, { module: "cron", error: String(error,), },);
  }
}
