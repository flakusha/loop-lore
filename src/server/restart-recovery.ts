// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Boot registry for restart reconciliation sweeps.
 *
 * After a crash, no durable row may stay in an in-flight state that no live
 * process owns: every registered sweep resolves such rows before seeding and
 * serving begin — usually to a terminal state, but resumed or adopted where
 * the work is recoverable: the `interrupted-jobs` sweep resumes a parked
 * deferred video job from its durable row, and the IVSS sweep adopts a render
 * the provider already finished. Sweeps run SEQUENTIALLY
 * in list order and every call is awaited; a rejection propagates immediately
 * and aborts boot — a dead store must not be served. The sweeps are
 * instance-scoped: each in-flight row carries the `owner_slug` of the
 * instance that started it, and the booting instance fails only its own
 * rows plus ownerless rows (written before owner scoping, or by a process
 * without a stable identity); a sibling's rows are live work there and are
 * never touched.
 *
 * The harness turn queue keeps its own instance-scoped, owner-scoped
 * recovery in `initHarnessTurnQueue` and is deliberately not registered here.
 * The `interrupted-jobs` sweep (journaled background jobs) either resumes a
 * parked job — whose mirrored `request_results` row must stay pending — or
 * fails the job; it therefore runs BEFORE the `request-results` sweep, which
 * skips rows still mirrored by a live `background_jobs` row.
 */
import type { Kysely, } from "kysely";
import { reconcileInterruptedRequests, } from "../async/restart-reconcile";
import { reconcileInterruptedJobs, } from "../characters/services/emotion-avatar-service/restart-reconcile";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { isChainRunJobRecord, restoreChainRunJob, } from "../generation/builder/run-job-recovery";
import { reconcileInterruptedAttempts, } from "../generation/cancellation-tracker/restart-reconcile";
import { createIvssRestartProvider, type IvssRestartProvider, } from "../generation/ivss/restart-provider";
import { reconcileInterruptedFragments, } from "../generation/ivss/restart-reconcile";
import { isMattingJobRecord, restoreMattingJob, } from "../generation/matting/job-recovery";
import { isVideoJobRecord, } from "../generation/video-job-record";
import { restoreVideoJob, } from "../generation/video-job-recovery";
import type { Logger, } from "../logger";
import { isExportJobRecord, restoreExportJob, } from "../routes/export-sse/job-recovery";
import { reconcileJournaledJobs, } from "../services/job-journal-recovery";
import { sweepStaleStoryTurns, } from "../story/game-master/orphan-sweep";

/** Per-reconciler counts, keyed by counter name. */
export interface ReconcileCounts {
  /** Rows moved out of an in-flight state into a terminal one. */
  readonly interrupted: number;
  /** Further subsystem-specific counters, logged verbatim. */
  readonly [key: string]: number | undefined;
}

/** Shared inputs every reconciler receives from the boot registry. */
export interface RestartContext {
  database: Kysely<DB>;
  logger: Logger;
  /** This instance's slug (`resolveInstanceSlugOrNull()`); scopes every sweep. */
  instanceSlug: string | null;
}

/** One restart sweep registered with the boot recovery registry. */
export interface RestartReconciler {
  /** Stable key under which this reconciler's counts appear in the summary. */
  readonly id: string;
  /**
   * Runs the sweep.
   * @param context Database and logger for the boot pass.
   * @returns Counts of rows moved to terminal states.
   * @throws Propagates storage failures — boot must not continue on a dead store.
   */
  run(context: RestartContext,): Promise<ReconcileCounts>;
}

/** Counts per reconciler id, in run order. */
export interface RestartRecoveryReport {
  readonly [id: string]: ReconcileCounts;
}

/**
 * Runs every registered reconciler sequentially in list order and awaits each;
 * a rejection propagates immediately and later reconcilers do not run. Emits
 * one structured info line with the whole report, plus one warn line when any
 * reconciler interrupted in-flight work.
 * @param context Database and logger for the boot pass.
 * @param reconcilers Sweeps to run, in order.
 * @returns Counts per reconciler id, in run order.
 * @throws Propagates the first reconciler failure — boot aborts.
 */
export async function runRestartRecovery(
  context: RestartContext,
  reconcilers: readonly RestartReconciler[],
): Promise<RestartRecoveryReport> {
  const report: { [id: string]: ReconcileCounts } = {};
  for (const reconciler of reconcilers) {
    report[reconciler.id] = await reconciler.run(context,);
  }

  context.logger.info("restart recovery complete", {
    ...report,
    instanceSlug: context.instanceSlug,
  },);

  const interrupted = reconcilers.reduce(
    (sum, reconciler,) => sum + (report[reconciler.id]?.interrupted ?? 0),
    0,
  );

  if (interrupted > 0) {
    context.logger.warn("restart recovery interrupted in-flight work", { ...report, },);
  }

  return report;
}

/**
 * Builds the boot reconciler list: every durable in-flight store that a
 * crash can orphan, in registration order. The `interrupted-jobs` sweep MUST
 * run before `request-results`: a journaled job kept alive (a parked video
 * job that will resume) mirrors onto a still-pending `request_results` row
 * which the later request sweep must not fail (see src/async/
 * restart-reconcile.ts).
 * @param options - config for restoring video jobs (API key resolution, upload dir)
 * @returns A fresh array with the six boot sweeps.
 */
export function createBootReconcilers(options: {
  config: Config;
  /**
   * IVSS provider seam override. `undefined` builds one from config (null
   * without a ComfyUI video provider); null/omitted disables adoption.
   */
  ivssProvider?: IvssRestartProvider | null;
},): readonly RestartReconciler[] {
  const { config, } = options;
  const ivssProvider = options.ivssProvider === undefined
    ? createIvssRestartProvider({ config, },)
    : options.ivssProvider;

  return [
    {
      id: "emotion-avatar-jobs",
      run: async ({ database, instanceSlug, },) => {
        const summary = await reconcileInterruptedJobs(database, { instanceSlug, },);
        return { interrupted: summary.interrupted, cached: summary.cached, };
      },
    },
    {
      id: "generation-attempts",
      run: async ({ database, instanceSlug, },) => {
        const summary = await reconcileInterruptedAttempts(database, { instanceSlug, },);
        return { interrupted: summary.interrupted, };
      },
    },
    {
      id: "interrupted-jobs",
      run: async ({ database, instanceSlug, logger, },) => {
        const summary = await reconcileJournaledJobs({
          database,
          instanceSlug,
          logger,
          restore: {
            video: (job,) => {
              const payload: unknown = job.payload;
              return isVideoJobRecord(payload,) && payload.id === job.id && payload.ownerId === job.ownerId
                ? restoreVideoJob(payload, { config, database, },)
                : "invalid";
            },
            matting: (job,) => {
              const payload: unknown = job.payload;
              return isMattingJobRecord(payload,) && payload.id === job.id && payload.ownerId === job.ownerId
                ? restoreMattingJob(payload, { database, },).then(() => "interrupted" as const)
                : Promise.resolve("invalid" as const,);
            },
            builder_run: (job,) => {
              const payload: unknown = job.payload;
              if (
                !isChainRunJobRecord(payload,) || payload.id !== job.id || payload.ownerId !== job.ownerId
              ) {
                return "invalid";
              }

              restoreChainRunJob(payload,);
              return "interrupted";
            },
            export_sse: (job,) => {
              const payload: unknown = job.payload;
              if (
                !isExportJobRecord(payload,) || payload.id !== job.id || payload.userId !== job.ownerId
              ) {
                return "invalid";
              }

              restoreExportJob(payload,);
              return "interrupted";
            },
          },
        },);

        return { interrupted: summary.interrupted, resumed: summary.resumed, invalid: summary.invalid, };
      },
    },
    {
      id: "request-results",
      run: async ({ database, instanceSlug, },) => {
        const summary = await reconcileInterruptedRequests(database, { instanceSlug, },);
        return { interrupted: summary.interrupted, };
      },
    },
    {
      id: "ivss-fragments",
      run: async ({ database, instanceSlug, },) => {
        const summary = await reconcileInterruptedFragments(database, {
          instanceSlug,
          provider: ivssProvider,
        },);

        return {
          interrupted: summary.interrupted,
          adopted: summary.adopted,
          scenesFailed: summary.scenesFailed,
        };
      },
    },
    {
      // Age-based, not owner-scoped: `story_turns` carries no owner_slug,
      // and a pending turn older than the staleness threshold is abandoned
      // regardless of which instance recorded it. Runs last so in-flight
      // work above settles first.
      id: "story-turns",
      run: async ({ database, },) => {
        const summary = await sweepStaleStoryTurns(database,);
        return { interrupted: summary.failed, };
      },
    },
  ];
}
