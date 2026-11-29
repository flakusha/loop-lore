// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * stdio-boot.test.ts — the shared stdio entrypoint boot seam. A rejected
 * boot is contained (no unhandled rejection), logged at error level and the
 * process is exited with code 1 via the injected exit seam even when the
 * logger flush stalls; a clean boot calls neither the error logger nor exit.
 *
 * Resource contract: each test owns the process-global logger via
 * `installFakeLogger()` and restores it in `finally`; `exit` is injected, so
 * the real `process.exit` is never called. No DB, ports or files are used.
 */

import { describe, expect, test, } from "bun:test";
import { type Logger, setGlobalLogger, } from "../../logger";
import { installFakeLogger, } from "../../test-utils/fake-logger";
import { FLUSH_TIMEOUT_MS, runStdioEntrypoint, } from "./stdio-boot";

describe("runStdioEntrypoint", () => {
  test("a rejected boot logs an error then exits with code 1, observed in one event list", async () => {
    const { calls, restore, } = installFakeLogger();
    try {
      await runStdioEntrypoint(Promise.reject(new Error("config parse failed",),), {
        module: "boot-test",
        exit: (code,) => {
          calls.push({ level: "exit", message: String(code,), args: [], },);
        },
      },);

      const levels = calls.map((call,) => call.level);
      const errorIndex = levels.indexOf("error",);
      const exitIndex = levels.indexOf("exit",);
      expect(errorIndex,).toBeGreaterThanOrEqual(0,);
      expect(exitIndex,).toBeGreaterThan(errorIndex,);
      expect(levels.filter((level,) => level === "exit"),).toEqual(["exit",],);
      const error = calls[errorIndex];
      expect(error?.message,).toContain("failed to boot",);
      expect(error?.args[0],).toBeInstanceOf(Error,);
      expect(error?.args[1],).toEqual({ module: "boot-test", },);
      // The fake logger records the awaited flush as its own level between
      // the error record and the exit marker.
      expect(levels.slice(errorIndex + 1, exitIndex,),).toEqual(["flush",],);
    } finally {
      restore();
    }
  });

  test("a clean boot calls neither exit nor the error logger", async () => {
    const { calls, restore, } = installFakeLogger();
    const exits: number[] = [];
    try {
      await runStdioEntrypoint(Promise.resolve(), { module: "boot-test", exit: (code,) => exits.push(code,), },);

      expect(exits,).toEqual([],);
      expect(calls.some((call,) => call.level === "error"),).toBe(false,);
      expect(calls.some((call,) => call.level === "exit"),).toBe(false,);
    } finally {
      restore();
    }
  });

  test("a flush that settles after the timeout still reaches exit(1)", async () => {
    // installFakeLogger captures the previous root and hands back a restore;
    // the slow logger replaces its fake for the duration of this test.
    const { restore, } = installFakeLogger();
    const captured: Array<{ level: string; message: string }> = [];
    const slowLogger: unknown = new Proxy({}, {
      get: (_target: unknown, level: string | symbol,) => {
        if (level === "child") { return () => slowLogger; }
        if (level === "flush") {
          // Never settles; the injected 30 ms bound must win the race, and no
          // timer is left pending after the test.
          return (): Promise<void> => new Promise<void>(() => undefined);
        }

        return (message: string, ..._args: unknown[]): void => {
          captured.push({ level: String(level,), message, },);
        };
      },
    },);

    setGlobalLogger(slowLogger as Logger,);
    // The injected bound must be strictly shorter than the default so the
    // never-settling flush loses the race deterministically.
    expect(30,).toBeLessThan(FLUSH_TIMEOUT_MS,);
    const exits: number[] = [];
    try {
      await runStdioEntrypoint(Promise.reject(new Error("slow flush",),), {
        module: "boot-test",
        // Short injected bound keeps this test well under 1s.
        flushTimeoutMs: 30,
        exit: (code,) => exits.push(code,),
      },);

      expect(exits,).toEqual([1,],);
      expect(captured.some((entry,) => entry.level === "error"),).toBe(true,);
    } finally {
      restore();
    }
  });
});
