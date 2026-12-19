// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/cron/types.ts — Cron scheduler types

import type { Config, } from "../config/schema";
import type { Db, } from "../db";
import type { FeatureSurface, } from "../features/surface";
import type { Logger, } from "../logger/types";

/** Runtime context threaded into every job run. */
export interface JobContext {
  database: Db;
  config: Config;
  /** Resolved capability surface shared by every job in this run. */
  features: FeatureSurface;
  logger: Logger;
}

/** Static definition of a scheduled job. */
export interface CronJobDef {
  /** Stable dotted name, e.g. "telemetry.retention". Matches config override key. */
  name: string;
  /** 5-field POSIX cron expression or nickname (@daily, @hourly, …). */
  schedule: string;
  /** Default-enabled; `config.cron.jobs[name].enabled` overrides. */
  enabled: boolean;
  /** Let the process exit while scheduled (default true — maintenance never blocks shutdown). */
  unref?: boolean;
  /** Daily maintenance job replayed once after boot recovery if missed. */
  catchUp?: boolean;
  /** Unit of work. Throw/reject → recorded + logged, job reschedules. */
  run: (ctx: JobContext,) => Promise<unknown>;
  /**
   * Catch-up window: when set, a boot after downtime runs the job once if its
   * persisted last success is missing or older than this many ms. Exactly one
   * replay per boot, never two. Ignored when `catchUp: true` — the claim-based
   * daily path owns replay for those jobs.
   */
  catchUpMs?: number;
}

/** Observable per-job status for admin + tests. */
export interface JobStatusEntry {
  name: string;
  schedule: string;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastError: string | null;
  runCount: number;
}

/** Minimal handle surface of `Bun.cron()` used by the registry. */
export interface CronHandle {
  stop(): CronHandle;
  ref(): CronHandle;
  unref(): CronHandle;
}

/**
 * Factory for the underlying timer. Defaults to `Bun.cron`; injectable so
 * unit tests never wait on real minute-granularity schedules.
 */
export type CronFactory = (
  expression: string,
  callback: () => void | Promise<void>,
  opts?: { tz?: string },
) => CronHandle;

/** Live scheduler instance. */
export interface Scheduler {
  stop(): void;
  getStatus(): JobStatusEntry[];
  runOnce(name: string,): Promise<unknown>;
  /** Replay each catch-up job whose persisted last success is stale. Idempotent. */
  catchUp(): Promise<void>;
}

/** */
export interface SchedulerDeps {
  database: Db;
  config: Config;
  logger: Logger;
  /** Resolved capability surface; defaults to the config profile. */
  features?: FeatureSurface;
  /** Defaults to the built-in job catalog. */
  jobs?: CronJobDef[];
  /** Defaults to `Bun.cron`. */
  cronImpl?: CronFactory;
}
