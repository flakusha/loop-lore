// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { openSync, readFileSync, unlinkSync, writeSync, } from "node:fs";

function processIsRunning(pid: number,): boolean {
  try {
    process.kill(pid, 0,);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Raised when a live build-lock owner outlives the caller's wait budget. */
export class BuildLockTimeoutError extends Error {
  readonly ownerPid: number | null;

  constructor(lockPath: string, waitedMs: number, ownerPid: number | null,) {
    super(
      `Timed out after ${waitedMs}ms waiting for build lock ${lockPath}` +
        (ownerPid === null ? "" : ` held by pid ${ownerPid}`) +
        "; another worker is building — wait for it or remove the lock if that pid has exited.",
    );

    this.name = "BuildLockTimeoutError";

    this.ownerPid = ownerPid;
  }
}

const DEFAULT_BUILD_LOCK_TIMEOUT_MS = 60_000;

/**
 * Exclusive build lock with stale-PID takeover. Creates `lockPath` (`wx`) and
 * returns its fd while the caller holds the lock; `null` once `isReady()` is
 * true (someone else finished the work). A lock whose owning PID is gone is
 * stolen so a killed worker cannot wedge the build forever.
 *
 * Waits at most `timeoutMs` for a live owner; a longer hold throws
 * `BuildLockTimeoutError` naming the owner instead of burning the hook budget.
 *
 * @throws BuildLockTimeoutError when a live owner does not release in time.
 * @throws Non-EEXIST filesystem errors on lock creation/read.
 */
export function acquireBuildLock(
  lockPath: string,
  isReady: () => boolean,
  timeoutMs = DEFAULT_BUILD_LOCK_TIMEOUT_MS,
): number | null {
  const start = Date.now();
  while (!isReady()) {
    try {
      const fd = openSync(lockPath, "wx", 0o600,);
      writeSync(fd, `${process.pid}\n`,);
      return fd;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") { throw error; }
    }

    const ownerPid = Number(readFileSync(lockPath, "utf8",).trim(),);
    const owner = ownerPid > 0 ? ownerPid : null;
    if (owner !== null && !processIsRunning(owner,)) {
      try {
        unlinkSync(lockPath,);
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") { throw error; }
      }
    }

    if (Date.now() - start >= timeoutMs) {
      throw new BuildLockTimeoutError(lockPath, timeoutMs, owner,);
    }

    Bun.sleepSync(25,);
  }

  return null;
}
