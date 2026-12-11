// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Owns the process-global logger for the duration of one test; callers call
 * `restore()` in `finally`. Owns no DB, port or file; restores the previous
 * root or its absence.
 */

import { getLogger, type Logger, setGlobalLogger, } from "../logger";

export interface CapturedLogCall {
  level: string;
  message: string;
  /** Every argument after the message, positionally as the caller passed them. */
  args: unknown[];
}

export interface FakeLoggerInstall {
  calls: CapturedLogCall[];
  restore: () => void;
}

/**
 * Swap the global logger for a capturing fake.
 * @returns the captured calls and a restore that reinstates the previous root
 */
export function installFakeLogger(): FakeLoggerInstall {
  const calls: CapturedLogCall[] = [];
  const fakeLogger: unknown = new Proxy({}, {
    get: (_target: unknown, level: string | symbol,) => {
      if (level === "child") { return () => fakeLogger; }
      return (message: string, ...args: unknown[]): void => {
        calls.push({ level: String(level,), message, args, },);
      };
    },
  },);

  // When no root exists, getLogger() throws; the holder itself is
  // `{ instance: Logger | null }` (packages/core/src/logger/index.ts:21), so
  // writing null back IS the faithful previous state - the public API has no
  // unset, and creating a throwaway root here would leak a started
  // AsyncLogQueue and leave a root behind after restore.
  const prev: Logger | null = (() => {
    try {
      return getLogger();
    } catch {
      return null;
    }
  })();

  setGlobalLogger(fakeLogger as Logger,);

  return {
    calls,
    // Narrowing assertion: prev is Logger | null; the holder is
    // `{ instance: Logger | null }` (packages/core/src/logger/index.ts:21),
    // so a null write restores the faithful previous absence of a root.
    restore: () => setGlobalLogger(prev as Logger,),
  };
}
