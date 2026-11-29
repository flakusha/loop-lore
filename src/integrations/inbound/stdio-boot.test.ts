// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * stdio-boot.test.ts — the shared stdio entrypoint boot seam. A rejected
 * boot is contained (no unhandled rejection), logged at error level and the
 * process is exited with code 1 via the injected exit seam; a clean boot
 * calls neither the error logger nor exit.
 */

import { describe, expect, test, } from "bun:test";
import { installFakeLogger, } from "../../test-utils/fake-logger";
import { runStdioEntrypoint, } from "./stdio-boot";

describe("runStdioEntrypoint", () => {
  test("a rejected boot logs an error then exits with code 1, in that order", async () => {
    const { calls, restore, } = installFakeLogger();
    const events: string[] = [];
    const exits: number[] = [];
    try {
      await runStdioEntrypoint(Promise.reject(new Error("config parse failed",),), {
        module: "boot-test",
        exit: (code,) => {
          events.push("exit",);
          exits.push(code,);
        },
      },);

      const error = calls.find((call,) => call.level === "error");
      expect(error,).toBeDefined();
      expect(error?.message,).toContain("failed to boot",);
      expect(error?.args[0],).toBeInstanceOf(Error,);
      events.unshift("log",);
      expect(events,).toEqual(["log", "exit",],);
      expect(exits,).toEqual([1,],);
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
    } finally {
      restore();
    }
  });
});
