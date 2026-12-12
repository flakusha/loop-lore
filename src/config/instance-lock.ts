// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/instance-lock.ts - cross-process guard against two loop-lore
// processes driving one instance dir (same derived slug by accident).
//
// Acquisition is an O_EXCL create of `<instanceDir>/instance.lock` holding
// the owner pid. A live holder fails boot loud; a dead holder (crash/kill)
// is reclaimed. Releasing (graceful shutdown) removes the file only while
// it still names this pid. `ponytail`: pid liveness via signal 0 — pid
// reuse after a crash can false-block until the reused pid exits; switch
// to flock(2) if that ever bites in practice.
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";

/** A held instance-dir lock. */
export interface InstanceLock {
  /** Absolute lock file path. */
  path: string;
  /** Release the lock (idempotent; unlinks only while still ours). */
  release(): void;
}

/**
 * @param pid Process id to probe
 * @returns true when a process with that pid exists (EPERM counts: the
 *          process exists, we just may not signal it)
 */
function pidAlive(pid: number,): boolean {
  try {
    process.kill(pid, 0,);
    return true;
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * @param lockPath Lock file path
 * @returns holder pid named in the lock file, or null when unreadable/garbage
 */
function readHolderPid(lockPath: string,): number | null {
  try {
    const firstLine = readFileSync(lockPath, "utf8",).split("\n", 1,)[0]?.trim() ?? "";
    const pid = Number(firstLine,);
    return Number.isInteger(pid,) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Acquire the exclusive lock for one instance dir, creating the dir first.
 * @param instanceDir Per-instance state dir to guard
 * @returns the held lock; call `release()` on graceful shutdown
 * @throws {Error} When a live process already holds the dir, naming its pid
 */
export function acquireInstanceLock(instanceDir: string,): InstanceLock {
  mkdirSync(instanceDir, { recursive: true, },);
  const lockPath = join(instanceDir, "instance.lock",);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, "wx",);
      writeFileSync(fd, `${process.pid}\n${new Date().toISOString()}\n`,);
      let released = false;
      return {
        path: lockPath,
        release(): void {
          if (released) { return; }
          released = true;
          try {
            closeSync(fd,);
          } catch { /* already closed */ }

          if (readHolderPid(lockPath,) === process.pid) {
            try {
              unlinkSync(lockPath,);
            } catch { /* raced removal */ }
          }
        },
      };
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") { throw error; }
    }

    const holder = readHolderPid(lockPath,);
    if (holder !== null && pidAlive(holder,)) {
      throw new Error(
        `another loop-lore instance is already using ${instanceDir} (pid ${holder}, lock ${lockPath}); ` +
          "stop it or choose a different instance/port",
      );
    }

    // Stale lock: dead holder or garbage contents — reclaim and retry once.
    try {
      unlinkSync(lockPath,);
    } catch { /* raced; the retry re-checks */ }
  }

  throw new Error(`could not acquire instance lock ${lockPath}; stop the other loop-lore instance first`,);
}
