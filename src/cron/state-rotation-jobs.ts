// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * State rotation cron jobs — scheduled idle seal + unreferenced-shard sweep
 * for the harness JSONL logs, kept out of `jobs.ts` to stay within its size
 * budget. `defaultJobs` spreads this slice in.
 */
import { join, } from "node:path";
import { defineJob, } from "./registry";
import type { CronJobDef, } from "./types";

/**
 * The state rotation job slice of the default catalog.
 * @returns CronJobDef[]
 */
export function stateRotationJobs(): CronJobDef[] {
  return [
    defineJob({
      name: "state.jsonl-rotation",
      // Idle-hour seal of low-traffic hot tails plus collection of crash/EBUSY
      // orphans; lossless (never deletes records, only unreferenced shards).
      schedule: "0 4 * * *",
      enabled: true,
      catchUp: true,
      run: async ({ logger, },) => {
        try {
          // Import-lazy like every catalog job: static imports would pull these
          // graphs into every cron catalog load.
          const { resolveInstanceDir, } = await import("../config/state-dir");
          const { HARNESS_DIR, HARNESS_LOG_FILENAME, } = await import("../harness/exec-log");
          const { sealIdleHot, sweepUnreferencedShards, } = await import("../harness/jsonl-rotation-maintenance");
          const { REPORTS_SPOOL_FILENAME, } = await import("../harness/reports-spool");
          const dir = join(resolveInstanceDir(), HARNESS_DIR,);
          const execSealed = sealIdleHot(dir, HARNESS_LOG_FILENAME, "executions",);
          const execSweep = sweepUnreferencedShards(dir, "executions",);
          const reportsSealed = sealIdleHot(dir, REPORTS_SPOOL_FILENAME, "reports",);
          const reportsSweep = sweepUnreferencedShards(dir, "reports",);
          const summary = {
            executions: { sealed: execSealed, removed: execSweep.removed.length, skipped: execSweep.skipped, },
            reports: { sealed: reportsSealed, removed: reportsSweep.removed.length, skipped: reportsSweep.skipped, },
          };

          logger.info("jsonl rotation maintenance complete", { module: "cron", ...summary, },);
          return summary;
        } catch (error) {
          logger.warn("jsonl rotation maintenance failed", { module: "cron", error: String(error,), },);
          return { error: String(error,), };
        }
      },
    },),
  ];
}
