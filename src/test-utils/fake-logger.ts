// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Install a capturing fake as the global logger for a test and restore the
 * previous root afterwards, guaranteeing a restorable root even when the
 * process had none (a throwaway real root is created in that case, so the
 * fake can never remain as an unrestorable global).
 */

import { createLogger, getLogger, type Logger, setGlobalLogger, } from "../logger";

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

  const prev: Logger = (() => {
    try {
      return getLogger();
    } catch {
      return createLogger();
    }
  })();

  setGlobalLogger(fakeLogger as Logger,);

  return { calls, restore: () => setGlobalLogger(prev,), };
}
