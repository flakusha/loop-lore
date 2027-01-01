// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/cron/registry.ts — Central registry for internal scheduled jobs.
//
// Replaces ad-hoc `setInterval` timers with named `Bun.cron` schedules:
// single lifecycle (start/stop), per-run status, and an error wrapper so a
// failing job is logged + recorded instead of killing the process.

import { featuresForOpts, } from "../features/surface";
import { recordJobSuccess, } from "./catch-up";
import { isCatchUpStale, recordCatchUpSuccess, } from "./maintenance-marker";
import type { CronFactory, CronJobDef, JobContext, JobStatusEntry, Scheduler, SchedulerDeps, } from "./types";

/**
 * Default factory — annotated so the `Bun.cron` overloads resolve to the callback form.
 * @param expression
 * @param callback
 * @param opts
 */
const defaultCron: CronFactory = (expression, callback, opts,) => Bun.cron(expression, callback, opts,);

/** The five model grading jobs governed by `config.cron.grading.enabled`. */
const GRADING_JOBS = new Set<string>([
  "models.rankings-prune",
  "models.news-poll",
  "models.reaction-grade",
  "models.global-import",
  "models.shadow-grade",
],);

interface LiveJob {
  def: CronJobDef;
  schedule: string;
  enabled: boolean;
  handle: { stop(): void } | null;
  lastRunAt: string | null;
  lastError: string | null;
  /** Parsed once at boot, refreshed once per run — never per status poll. */
  nextRunAt: string | null;
  runCount: number;
  /** In-flight flag for the overlap guard (one run per job at a time). */
  running: boolean;
  /** Boot-resolved run context, reused by scheduled fires and catch-up. */
  ctx: JobContext;
}

/**
 * Declare a job. Applies `unref: true` default; validation happens at
 * `startScheduler` time (unknown schedule → throw with the job name).
 * @param def
 * @returns CronJobDef
 */
export function defineJob(def: CronJobDef,): CronJobDef {
  return { unref: true, ...def, };
}

/**
 * Validate a schedule now — `Bun.cron.parse` throws on malformed input and
 * returns null when it cannot compute a next fire time.
 * @param name
 * @param schedule
 * @returns ISO next fire time, cached on the live job for status reads
 * @throws {Error} when the expression is malformed or yields no next fire time
 */
function assertValidSchedule(name: string, schedule: string,): string {
  let parsed: Date | null = null;
  try {
    parsed = Bun.cron.parse(schedule,);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error,);
    throw new Error(`Invalid cron schedule for job "${name}": ${schedule} (${reason})`, { cause: error, },);
  }

  if (parsed === null) {
    throw new Error(`Invalid cron schedule for job "${name}": ${schedule}`,);
  }

  return parsed.toISOString();
}

/**
 * Start all enabled jobs. Unknown job names in `config.cron.jobs` are
 * rejected loudly — a typo'd override must fail at boot, not silently idle.
 * Publishes itself via `setScheduler` so admin routes can reach it.
 * @param deps
 * @returns void
 * @throws {Error}
 * @throws {Error}
 * @throws {Error}
 */
export function startScheduler(deps: SchedulerDeps,): Scheduler {
  const { database, config, logger, } = deps;
  const features = featuresForOpts({ config, features: deps.features, },);
  const cronImpl: CronFactory = deps.cronImpl ?? defaultCron;
  const defs = deps.jobs ?? [];
  const masterEnabled = config.cron.enabled !== false;
  const overrides = config.cron.jobs ?? {};
  const gradingEnabled = config.cron.grading?.enabled !== false;

  const unknown = Object.keys(overrides,).filter((name,) => !defs.some((d,) => d.name === name));
  if (unknown.length > 0) {
    throw new Error(`Unknown cron job override(s): ${unknown.join(", ",)}`,);
  }

  const live = new Map<string, LiveJob>();

  /**
   * @param job
   * @param ctx
   */
  async function invoke(job: LiveJob, ctx: JobContext,): Promise<unknown> {
    // Per-job overlap guard: a run that outlives its interval, or an admin
    // runOnce fired mid-flight, must not stack a second concurrent run of
    // the same job.
    if (job.running) {
      ctx.logger.warn(`cron job skipped: ${job.def.name} already in flight`, { module: "cron", },);
      return { skipped: "in_flight", };
    }

    job.running = true;
    try {
      try {
        const result = await job.def.run(ctx,);
        if (job.def.catchUp === true) { await recordJobSuccess(database, job.def.name,); }
        job.lastRunAt = new Date().toISOString();
        job.lastError = null;
        job.runCount += 1;
        await recordCatchUpSuccess(job, ctx, database,);
        return result;
      } catch (error: unknown) {
        job.lastError = String(error,);
        ctx.logger.error(`cron job failed: ${job.def.name}`, undefined, { error: String(error,), },);
        throw error;
      }
    } finally {
      job.running = false;
      // Refresh once per actual run; getStatus() is polled and must not parse.
      try {
        job.nextRunAt = Bun.cron.parse(job.schedule,)?.toISOString() ?? null;
      } catch {
        job.nextRunAt = null;
      }
    }
  }

  for (const def of defs) {
    const override = overrides[def.name] ?? {};
    const enabled = masterEnabled && (!GRADING_JOBS.has(def.name,) || gradingEnabled) &&
      (override.enabled ?? def.enabled);

    const schedule = override.schedule ?? def.schedule;
    const ctx: JobContext = {
      database,
      config,
      features,
      logger: logger.child({ module: `cron:${def.name}`, },),
    };

    const job: LiveJob = {
      def,
      schedule,
      enabled,
      handle: null,
      lastRunAt: null,
      lastError: null,
      nextRunAt: null,
      runCount: 0,
      running: false,
      ctx,
    };

    live.set(def.name, job,);
    if (!enabled) { continue; }

    job.nextRunAt = assertValidSchedule(def.name, schedule,);

    const handle = cronImpl(schedule, () => {
      void invoke(job, ctx,).catch(() => {
        // Recorded + logged in invoke(); must not escape into the scheduler.
      },);
    },);

    if (def.unref !== false) { handle.unref(); }
    job.handle = handle;
    logger.info(`cron job scheduled: ${def.name}`, { module: "cron", schedule, },);
  }

  const getStatus = (): JobStatusEntry[] =>
    Array.from(live.values(), (job,) => ({
      name: job.def.name,
      schedule: job.schedule,
      enabled: job.enabled,
      lastRunAt: job.lastRunAt,
      nextRunAt: job.enabled ? job.nextRunAt : null,
      lastError: job.lastError,
      runCount: job.runCount,
    }),);

  /**
   * Replay each stale catch-up job once. The persisted success marker is the
   * dedupe: a completed replay is never repeated by a later call or boot, and
   * the per-job in-flight guard keeps concurrent calls from stacking.
   */
  async function catchUp(): Promise<void> {
    for (const job of live.values()) {
      if (!job.enabled || job.def.catchUpMs === undefined) { continue; }
      // Claim-path jobs (`catchUp: true`, replayed by runCronCatchUp on
      // cron_job_state) are owned by that mechanism: replaying them here
      // too would run the job twice per boot. A both-flag job replays
      // exactly once, via the claim path.
      if (job.def.catchUp === true) { continue; }
      if (!(await isCatchUpStale(job, database, logger,))) { continue; }

      try {
        await invoke(job, job.ctx,);
      } catch { /* invoke() recorded and logged it; a failed replay retries next boot */ }
    }
  }

  const scheduler: Scheduler = {
    /**
     * @returns {void}
     */
    stop(): void {
      for (const job of live.values()) {
        job.handle?.stop();
        job.handle = null;
      }

      if (getScheduler() === scheduler) { setScheduler(null,); }
    },
    getStatus,
    /**
     * @param {string} name
     * @throws {Error}
     * @returns {Promise<unknown>}
     */
    async runOnce(name: string,): Promise<unknown> {
      const job = live.get(name,);
      if (!job) { throw new Error(`Unknown cron job: ${name}`,); }
      return invoke(job, {
        database,
        config,
        features,
        logger: logger.child({ module: `cron:${name}`, },),
      },);
    },
    catchUp,
  };

  setScheduler(scheduler,);
  return scheduler;
}

let activeScheduler: Scheduler | null = null;

/**
 * Publish the live scheduler for admin routes. Called once from app startup.
 * @param scheduler
 * @returns void
 */
export function setScheduler(scheduler: Scheduler | null,): void {
  activeScheduler = scheduler;
}

/**
 * Scheduler handle for admin status/trigger endpoints (null when not booted).
 * @returns {Scheduler | null}
 */
export function getScheduler(): Scheduler | null {
  return activeScheduler;
}
