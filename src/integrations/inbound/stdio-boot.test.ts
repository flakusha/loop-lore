// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * stdio-boot.test.ts — the shared stdio entrypoint boot seam. A rejected
 * boot is contained (no unhandled rejection), logged at error level and
 * marks `process.exitCode = 1`; a clean boot leaves the exit code alone.
 */

import { describe, expect, test, } from "bun:test";
import { installFakeLogger, } from "../../test-utils/fake-logger";
import { runStdioEntrypoint, } from "./stdio-boot";

describe("runStdioEntrypoint", () => {
  test("a rejected boot logs an error and sets exit code 1", async () => {
    const prevCode = process.exitCode ?? 0;
    const { calls, restore, } = installFakeLogger();
    try {
      await runStdioEntrypoint(Promise.reject(new Error("config parse failed",),), "boot-test",);

      expect(process.exitCode,).toBe(1,);
      const error = calls.find((call,) => call.level === "error");
      expect(error,).toBeDefined();
      expect(error?.message,).toContain("failed to boot",);
      expect(error?.args[0],).toBeInstanceOf(Error,);
    } finally {
      process.exitCode = prevCode;
      restore();
    }
  });

  test("a clean boot leaves the exit code untouched", async () => {
    const prevCode = process.exitCode ?? 0;
    process.exitCode = 7;
    const { calls, restore, } = installFakeLogger();
    try {
      await runStdioEntrypoint(Promise.resolve(), "boot-test",);

      expect(process.exitCode,).toBe(7,);
      expect(calls.some((call,) => call.level === "error"),).toBe(false,);
    } finally {
      process.exitCode = prevCode;
      restore();
    }
  });
});
