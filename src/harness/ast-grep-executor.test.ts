// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { AstGrepDeadline, } from "./ast-grep-executor";
import { AST_GREP_BINARY, createAstGrepExecutor, } from "./ast-grep-executor";
import type { ExternalProcess, ExternalSpawnOptions, } from "./external-tools";

function stream(text: string,): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller,) {
      controller.enqueue(new TextEncoder().encode(text,),);
      controller.close();
    },
  },);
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

  test("reports spawn faults as typed failures", async () => {
    const fake = fakeSpawn({ spawnError: new Error("spawn denied",), },);
    const execute = createAstGrepExecutor({ spawn: fake.spawn, deadline: fakeDeadline([],), },);
    const result = await execute({ argv, cwd: "/repo", timeoutMs: 10, },);

    expect(result.exitCode,).toBe(-1,);
    expect(result.stderr,).toContain("spawn denied",);
    expect(fake.calls(),).toHaveLength(1,);
  });

  test("never spawns a different binary", async () => {
    const fake = fakeSpawn();
    const execute = createAstGrepExecutor({ spawn: fake.spawn, deadline: fakeDeadline([],), },);
    const result = await execute({ argv: ["other", "run",], cwd: "/repo", timeoutMs: 10, },);

    expect(result.exitCode,).toBe(-1,);
    expect(fake.calls(),).toHaveLength(0,);
  });
});
