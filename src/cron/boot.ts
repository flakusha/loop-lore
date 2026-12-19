// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Config, } from "../config/schema";
import type { Db, } from "../db";
import type { FeatureSurface, } from "../features/surface";
import { createLogger, getLogger, } from "../logger";
import type { Logger, } from "../logger/types";
import { configureBackupScheduling, } from "../resource/backup-scheduler";
import { defaultJobs, } from "./jobs";
import { startScheduler, } from "./registry";
import type { Scheduler, } from "./types";

/** */
export interface AppSchedulerDeps {
  database: Db;
  config: Config;
  logger?: Logger;
  /** Pre-resolved capability surface; defaults to the config profile. */
  features?: FeatureSurface;
}

/**
 * Resolve the scheduler logger: explicit dep wins, else the global root,
 * else a quiet error-level instance (scripts that never init logging).
 * @param explicit
 * @returns Logger
 */
function resolveLogger(explicit?: Logger,): Logger {
  if (explicit) { return explicit; }
  try {
    return getLogger();
  } catch {
    return createLogger({ level: "error", },);
  }
}

/**
 * Apply operator config to the one event-driven backup scheduler.
 * @param config
 */
export function configureAppBackupScheduling(config: Config,): void {
  configureBackupScheduling({
    enabled: config.db.backupEnabled,
    keepSnapshots: config.db.snapshotRetention,
  },);
}

/**
 * Start the internal scheduler with the default job catalog: offload scan
 * (replaces startOffloadDaemon), telemetry retention, key-rotation checks,
 * memory decay/purge, and provider rescans. Jobs are unref'd
 * minute-granularity timers — safe to start under e2e servers and invisible
 * to unit tests (never imported there).
 * @param deps
 * @returns void
 */
export function startAppScheduler(deps: AppSchedulerDeps,): Scheduler {
  configureAppBackupScheduling(deps.config,);
  const scheduler = startScheduler({
    database: deps.database,
    config: deps.config,
    features: deps.features,
    logger: resolveLogger(deps.logger,),
    jobs: defaultJobs(),
  },);

  // Replay a maintenance window missed while the process was down exactly
  // once: the persisted last-success marker dedupes across boots.
  void scheduler.catchUp();
  return scheduler;
}
