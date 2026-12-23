// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, vi, } from "bun:test";
import type { AstGrepDeadline, } from "./ast-grep-executor";
import { AST_GREP_BINARY, createAstGrepExecutor, readCapped, } from "./ast-grep-executor";
import type { ExternalProcess, ExternalSpawnOptions, } from "./external-tools";

function stream(text: string,): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller,) {
      controller.enqueue(new TextEncoder().encode(text,),);
      controller.close();
    },
  },);
}

function pendingStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({ start() {}, },);
}

function failingStream(message: string,): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller,) {
      controller.error(new Error(message,),);
    },
  },);
}

/** Let the executor's promise continuations run while timers are faked. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
}

interface FakeResult {
  stdout?: string;
  stderr?: string;
  code?: number;
  spawnError?: Error;
}

function fakeSpawn(result: FakeResult = {},) {
  const calls: ExternalSpawnOptions[] = [];
  let killed = false;
  const spawn = (opts: ExternalSpawnOptions,): ExternalProcess => {
    calls.push(opts,);
    if (result.spawnError) { throw result.spawnError; }
    return {
      stdout: stream(result.stdout ?? "",),
      stderr: stream(result.stderr ?? "",),
      exited: Promise.resolve(result.code ?? 0,),
      kill: () => {
        killed = true;
      },
    };
  };

  return { spawn, calls: () => calls, killed: () => killed, };
}

function fakeDeadline(seen: number[],): (timeoutMs: number,) => AstGrepDeadline {
  return (timeoutMs,) => {
    seen.push(timeoutMs,);
    return { promise: Promise.withResolvers<never>().promise, cancel: () => {}, };
  };
}

const argv = [AST_GREP_BINARY, "run", "-p", "x", "--json=stream",];

describe("ast-grep executor", () => {
  test("spawns the fixed argv with validated cwd and the requested timeout", async () => {
    const fake = fakeSpawn({ stdout: "ok\n", },);
    const seen: number[] = [];
    const execute = createAstGrepExecutor({ spawn: fake.spawn, deadline: fakeDeadline(seen,), },);
    const result = await execute({ argv, cwd: "/repo", timeoutMs: 1_234, },);

    expect(result.stdout,).toBe("ok\n",);
    expect(fake.calls()[0]?.cmd,).toEqual(argv,);
    expect(fake.calls()[0]?.cwd,).toBe("/repo",);
    expect(fake.calls()[0]?.stdin,).toBe("ignore",);
    expect(fake.calls()[0]?.stdout,).toBe("pipe",);
    expect(seen,).toEqual([1_234,],);
  });

  test("caps stdout and stderr and preserves the child exit code", async () => {
    const fake = fakeSpawn({ stdout: "x".repeat(500,), stderr: "e".repeat(500,), code: 2, },);
    const execute = createAstGrepExecutor({
      spawn: fake.spawn,
      deadline: fakeDeadline([],),
      maxOutputChars: 50,
    },);

    const result = await execute({ argv, cwd: "/repo", timeoutMs: 10, },);

    expect(result.stdout.length,).toBe(50,);
    expect(result.stderr?.length,).toBe(50,);
    expect(result.exitCode,).toBe(2,);
  });

  test("caps oversized stdout at the character limit and cancels the child stream", async () => {
    const chunk = new TextEncoder().encode("x".repeat(1_024,),);
    let produced = 0;
    let cancelled = false;
    const spawn = (): ExternalProcess => ({
      stdout: new ReadableStream<Uint8Array>({
        pull(controller,) {
          if (produced >= 64) {
            controller.close();
            return;
          }

          produced++;
          controller.enqueue(chunk,);
        },
        cancel() {
          cancelled = true;
        },
      },),
      stderr: stream("",),
      exited: Promise.resolve(0,),
      kill: () => {},
    });

    const execute = createAstGrepExecutor({ spawn, deadline: fakeDeadline([],), maxOutputChars: 50, },);

    const result = await execute({ argv, cwd: "/repo", timeoutMs: 10, },);

    expect(result.stdout.length,).toBe(50,);
    expect(cancelled,).toBe(true,);
    expect(produced,).toBeLessThan(8,);
  });

  test("returns under-limit output unchanged", async () => {
    const text = await readCapped(stream("héllo ✓\n",), 100,);

    expect(text,).toBe("héllo ✓\n",);
  });

  test("cuts at a character boundary so the cap leaves no half surrogate", async () => {
    const text = await readCapped(stream("a".repeat(49,) + "😀tail",), 50,);

    expect(text.length,).toBe(49,);
    expect(text.includes("\uFFFD",),).toBe(false,);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(text,),).toBe(false,);
  });

  test("reports spawn faults as typed failures", async () => {
    const fake = fakeSpawn({ spawnError: new Error("spawn denied",), },);
    const execute = createAstGrepExecutor({ spawn: fake.spawn, deadline: fakeDeadline([],), },);
    const result = await execute({ argv, cwd: "/repo", timeoutMs: 10, },);

    expect(result.exitCode,).toBe(-1,);
    expect(result.stderr,).toContain("spawn denied",);
    expect(fake.calls(),).toHaveLength(1,);
  });

  test("redacts credential remotes from spawn fault messages", async () => {
    const fake = fakeSpawn({
      spawnError: new Error(
        "spawn failed for https://user:hunter2@github.com/o/r.git?token=abc",
      ),
    },);

    const execute = createAstGrepExecutor({ spawn: fake.spawn, deadline: fakeDeadline([],), },);
    const result = await execute({ argv, cwd: "/repo", timeoutMs: 10, },);

    expect(result.exitCode,).toBe(-1,);
    expect(result.stderr,).toContain("https://github.com/o/r.git",);
    expect(result.stderr,).not.toContain("hunter2",);
    expect(result.stderr,).not.toContain("token=abc",);
  });

  test("never spawns a different binary", async () => {
    const fake = fakeSpawn();
    const execute = createAstGrepExecutor({ spawn: fake.spawn, deadline: fakeDeadline([],), },);
    const result = await execute({ argv: ["other", "run",], cwd: "/repo", timeoutMs: 10, },);

    expect(result.exitCode,).toBe(-1,);
    expect(fake.calls(),).toHaveLength(0,);
  });

  test("timeout/error kills child, drains, and returns failure", async () => {
    const kills: Array<string | undefined> = [];
    const { promise: exited, resolve: resolveExited, } = Promise.withResolvers<number>();
    const spawn = (): ExternalProcess => ({
      stdout: stream("partial",),
      stderr: stream("err",),
      exited,
      kill: (signal,) => {
        kills.push(signal,);
        if (signal === "SIGKILL") { resolveExited(-9,); }
      },
    });

    const deadline = () => ({ promise: Promise.reject(new Error("deadline",),), cancel: () => {}, });
    const execute = createAstGrepExecutor({ spawn, deadline, },);
    const result = await execute({ argv, cwd: "/repo", timeoutMs: 10, },);

    expect(result.exitCode,).toBe(-1,);
    expect(result.stderr,).toContain("deadline",);
    expect(kills[0],).toBeUndefined();
    // A SIGTERM-ignoring child must still be reaped by the SIGKILL escalation.
    expect(kills,).toContain("SIGKILL",);
  });

  test("escalates to SIGKILL when the child ignores SIGTERM", async () => {
    vi.useFakeTimers();
    try {
      const kills: Array<string | undefined> = [];
      const { promise: exited, resolve: resolveExited, } = Promise.withResolvers<number>();
      const spawn = (): ExternalProcess => ({
        stdout: stream("",),
        stderr: stream("",),
        exited,
        kill: (signal,) => {
          kills.push(signal,);
          // The fake child ignores SIGTERM and only dies on SIGKILL.
          if (signal === "SIGKILL") { resolveExited(-9,); }
        },
      });

      const deadline = () => ({ promise: Promise.reject(new Error("deadline",),), cancel: () => {}, });
      const execute = createAstGrepExecutor({ spawn, deadline, },);
      const run = execute({ argv, cwd: "/repo", timeoutMs: 10, },);

      await flushMicrotasks();
      expect(kills,).toEqual([undefined,],);

      vi.advanceTimersByTime(250,);
      await flushMicrotasks();
      const result = await run;

      expect(kills,).toEqual([undefined, "SIGKILL",],);
      expect(result.exitCode,).toBe(-1,);
      expect(result.stderr,).toContain("deadline",);
    } finally {
      vi.useRealTimers();
    }
  });

  test("handles a rejected drain with no unhandled rejection", async () => {
    vi.useFakeTimers();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown,) => {
      unhandled.push(reason,);
    };

    process.on("unhandledRejection", onUnhandled,);
    try {
      const kills: Array<string | undefined> = [];
      const { promise: exited, resolve: resolveExited, } = Promise.withResolvers<number>();
      const spawn = (): ExternalProcess => ({
        stdout: failingStream("pipe broke",),
        stderr: stream("",),
        exited,
        kill: (signal,) => {
          kills.push(signal,);
          if (signal === "SIGKILL") { resolveExited(-9,); }
        },
      });

      const deadline = () => ({ promise: Promise.reject(new Error("deadline",),), cancel: () => {}, });
      const execute = createAstGrepExecutor({ spawn, deadline, },);
      const run = execute({ argv, cwd: "/repo", timeoutMs: 10, },);

      await flushMicrotasks();
      vi.advanceTimersByTime(250,);
      await flushMicrotasks();
      const result = await run;

      expect(result.exitCode,).toBe(-1,);
      expect(result.stderr,).toContain("deadline",);
      await flushMicrotasks();
      expect(unhandled,).toEqual([],);
    } finally {
      process.off("unhandledRejection", onUnhandled,);
      vi.useRealTimers();
    }
  });

  test("gives up boundedly when the killed child never exits or closes its pipes", async () => {
    vi.useFakeTimers();
    try {
      const kills: Array<string | undefined> = [];
      const spawn = (): ExternalProcess => ({
        stdout: pendingStream(),
        stderr: pendingStream(),
        exited: Promise.withResolvers<number>().promise,
        kill: (signal,) => {
          kills.push(signal,);
        },
      });

      const deadline = () => ({ promise: Promise.reject(new Error("deadline",),), cancel: () => {}, });
      const execute = createAstGrepExecutor({ spawn, deadline, },);
      const run = execute({ argv, cwd: "/repo", timeoutMs: 10, },);

      await flushMicrotasks();
      vi.advanceTimersByTime(250,);
      await flushMicrotasks();
      expect(kills,).toEqual([undefined, "SIGKILL",],);

      // Past the give-up bound the executor returns even though the child never exits.
      vi.advanceTimersByTime(500,);
      await flushMicrotasks();
      const result = await run;

      expect(result.exitCode,).toBe(-1,);
      expect(result.stderr,).toContain("deadline",);
    } finally {
      vi.useRealTimers();
    }
  });
});
