// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { runWithOneRetry, } from "./browser-spec-retry";

describe("runWithOneRetry", () => {
  test("does not retry a passing spec", async () => {
    let calls = 0;
    const retried: number[] = [];
    const exitCode = await runWithOneRetry(
      async () => {
        calls += 1;
        return 0;
      },
      (first,) => {
        retried.push(first,);
      },
    );
    expect(exitCode,).toBe(0,);
    expect(calls,).toBe(1,);
    expect(retried,).toEqual([],);
  });

  test("retries a failing spec once and returns the retry's exit code", async () => {
    let calls = 0;
    const retried: number[] = [];
    const exitCode = await runWithOneRetry(
      async () => {
        calls += 1;
        return calls === 1 ? 2 : 0;
      },
      (first,) => {
        retried.push(first,);
      },
    );
    expect(exitCode,).toBe(0,);
    expect(retried,).toEqual([2,],);
    expect(calls,).toBe(2,);
  });

  test("reports failure when the retry fails too", async () => {
    let calls = 0;
    const retried: number[] = [];
    const exitCode = await runWithOneRetry(
      async () => {
        calls += 1;
        return calls === 1 ? 1 : 3;
      },
      (first,) => {
        retried.push(first,);
      },
    );
    expect(exitCode,).toBe(3,);
    expect(retried,).toEqual([1,],);
    expect(calls,).toBe(2,);
  });
});
