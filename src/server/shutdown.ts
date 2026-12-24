// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Server shutdown wiring. Split out of `start.ts` so boot orchestration stays
 * under the strict file-size budget; behavior is unchanged.
 */
import { flushActiveStore, } from "../async";
import { getScheduler, } from "../cron";
import { closeHarnessRuntime, } from "../integrations/harness/runtime";
import { clearBootSentinel, } from "../integrity/boot";
import { getLogger, } from "../logger";
import { unloadAllPlugins, } from "../plugins";
import { getJobJournal, } from "../services/job-journal";
import { asError, } from "../utils";

/** Exit code for a clean, signal-triggered shutdown. */
const CLEAN_EXIT_CODE = 0;
/** Exit code for a crash-path shutdown (a supervisor must see non-zero). */
const CRASH_EXIT_CODE = 1;
/** Budget for the whole teardown before a forced non-zero exit. */
const SHUTDOWN_TIMEOUT = 5000;

/** Resources the shutdown path owns and releases, in order. */
export interface ShutdownResources {
  domainConfigWatcher: { close(): void; __close?: () => void } | undefined;
  backgroundServices: { stop: () => void };
  serverManager: { stopAll: () => Promise<void>; killAllSync: () => void };
  stdioProxy: { close: () => Promise<void> } | undefined;
  httpServer: { stop: () => void };
  httpsServer: { stop: () => void } | undefined;
  logger: ReturnType<typeof getLogger>;
  /** Instance-dir lock; released on graceful shutdown only (a crash leaves
   * the file for the next boot's dead-pid reclaim). */
  instanceLock?: { release(): void };
  /** Boot self-announce handle; revoked (best-effort) on graceful stop so
   * own `instance_projects` rows do not linger stale after a clean exit. */
  selfAnnounce?: { stop(): void; revoke(): Promise<void> };
}

/** Shutdown wiring options. */
export interface ShutdownOptions {
  /** Under a watchdog, skip the crash handlers so an uncaught exception exits
   * non-zero and the supervisor observes the crash instead of a graceful exit. */
  installCrashHandlers?: boolean;
  /** Bound on the whole teardown sequence before a forced non-zero exit. */
  shutdownTimeoutMs?: number;
}

/** Register hard-exit, signal, and fatal-error shutdown handlers. */
export function registerShutdownHandlers(
  resources: ShutdownResources,
  options: ShutdownOptions = {},
): void {
  const { installCrashHandlers = true, shutdownTimeoutMs = SHUTDOWN_TIMEOUT, } = options;
  const {
    domainConfigWatcher,
    backgroundServices,
    serverManager,
    stdioProxy,
    httpServer,
    httpsServer,
    instanceLock,
    selfAnnounce,
    logger,
  } = resources;

  process.on("exit", (code,) => {
    // Only a clean exit clears the sentinel. Crashes/non-zero exits leave it
    // in place so the next boot detects the unclean shutdown.
    if (code === 0) { clearBootSentinel(); }
    serverManager.killAllSync();
    closeHarnessRuntime();
  },);

  const shutdown = async ({ exitCode, }: { exitCode: number },): Promise<void> => {
    // One bound covers the entire teardown (including logger flush): a stuck
    // server stop, plugin unload, or stdio close must still exit. The forced
    // exit is non-zero so the exit handler leaves the clean-boot sentinel set.
    const timer = setTimeout(() => {
      process.stderr.write(`[shutdown] teardown timed out after ${shutdownTimeoutMs}ms; forcing exit\n`,);
      try {
        // Best-effort only; a hanging logger flush must not block the exit.
        void Promise.resolve(logger.flush(),).catch(() => undefined);
      } catch {
        /* last resort */
      }

      process.exit(CRASH_EXIT_CODE,);
    }, shutdownTimeoutMs,);

    try {
      domainConfigWatcher?.__close?.();
      backgroundServices.stop();
      // Self-announce revoke is best-effort: rows left behind read stale
      // after INSTANCE_PROJECT_STALE_MS, never a teardown failure.
      if (selfAnnounce) {
        try {
          await selfAnnounce.revoke();
        } catch (err) {
          logger.error("[shutdown] instance-project self-revoke failed; continuing teardown", asError(err,),);
        }
      }

      getScheduler()?.stop();
      await flushActiveStore();
      // Drain the durable job journal before anything exits: put/release writes
      // still queued here would otherwise never reach background_jobs, leaving
      // boot reconciliation with nothing to fail and clients polling 404s.
      try {
        await getJobJournal()?.flush();
      } catch (err) {
        logger.error("[shutdown] job journal flush failed; continuing teardown", asError(err,),);
      }

      await serverManager.stopAll();
      closeHarnessRuntime();
      await unloadAllPlugins();
      await stdioProxy?.close();
      httpServer.stop();
      httpsServer?.stop();
      instanceLock?.release();

      await logger.flush();
      clearTimeout(timer,);
      process.exit(exitCode,);
    } catch (err) {
      clearTimeout(timer,);
      throw err;
    }
  };

  /** Run shutdown, guaranteeing a rejected step still exits the process. */
  function runShutdown({ signal, exitCode, }: { signal: string; exitCode: number },): void {
    shutdown({ exitCode, },).catch((err,) => {
      process.stderr.write(`[shutdown] ${signal} failed: ${String(err,)}\n`,);
      process.exit(1,);
    },);
  }

  process.on("SIGTERM", () => runShutdown({ signal: "SIGTERM", exitCode: CLEAN_EXIT_CODE, },),);
  process.on("SIGINT", () => runShutdown({ signal: "SIGINT", exitCode: CLEAN_EXIT_CODE, },),);
  // SIGHUP is unsupported on Windows — registering a handler there throws at
  // boot. Windows never delivers SIGHUP, so omitting the handler is safe.
  if (process.platform !== "win32") {
    process.on("SIGHUP", () => runShutdown({ signal: "SIGHUP", exitCode: CLEAN_EXIT_CODE, },),);
  }

  if (installCrashHandlers) {
    process.on("uncaughtException", (err,) => {
      try {
        // Pass the Error object (not String(err)) so the logger captures the
        // full stack for maxStackBytes post-mortem analysis.
        logger.fatal({ message: "Uncaught exception", }, err,);
      } catch {
        /* last resort */
      }

      runShutdown({ signal: "uncaughtException", exitCode: CRASH_EXIT_CODE, },);
    },);

    process.on("unhandledRejection", (reason,) => {
      try {
        const err = reason instanceof Error ? reason : new Error(String(reason,),);
        logger.fatal({ message: "Unhandled rejection", }, err,);
      } catch {
        /* last resort */
      }

      runShutdown({ signal: "unhandledRejection", exitCode: CRASH_EXIT_CODE, },);
    },);
  }
}
