// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the scoped child spawn (`external-tools-spawn.ts`). Parallel-safe:
 * every test builds its own mkdtemp fixture and cleans it in afterEach,
 * including failure paths. No ports, no fixed paths, no shared globals.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, sep, } from "node:path";
import {
  type ExternalProcess,
  type ExternalSpawnOptions,
  MAX_EXTERNAL_OUTPUT_BYTES,
  runExternal,
} from "./external-tools-spawn";

interface FakeOptions {
  stdout?: string;
  stderr?: string;
  code?: number;
}

function stream(text: string,): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller,) {
      controller.enqueue(new TextEncoder().encode(text,),);
      controller.close();
    },
  },);
}

function fakeSpawn(result: FakeOptions = {},) {
  let last: ExternalSpawnOptions | undefined;
  const spawn = (opts: ExternalSpawnOptions,): ExternalProcess => {
    last = opts;
    return {
      stdout: stream(result.stdout ?? "ok",),
      stderr: stream(result.stderr ?? "",),
      exited: Promise.resolve(result.code ?? 0,),
      kill: () => {},
    };
  };

  return { spawn, calls: () => last, };
}

describe("external tool spawn scope", () => {
  const created: string[] = [];

  afterEach(() => {
    for (const dir of created.splice(0,)) {
      rmSync(dir, { recursive: true, force: true, },);
    }
  },);

  it("spawns in the resolved cwd, so a symlink swapped after the check cannot escape", async () => {
    const root = mkdtempSync(join(tmpdir(), "loop-lore-spawn-root-",),);
    const outside = mkdtempSync(join(tmpdir(), "loop-lore-spawn-outside-",),);
    created.push(root, outside,);
    const real = join(root, "real",);
    mkdirSync(real,);
    const link = join(root, "link",);
    symlinkSync(real, link,);

    const fake = fakeSpawn();
    // The swap happens at spawn time — the OS resolves the symlink then, so
    // the injected seam reproduces the same window as the real spawn.
    const spawn = (opts: ExternalSpawnOptions,): ExternalProcess => {
      rmSync(link, { force: true, },);
      symlinkSync(outside, link,);
      return fake.spawn(opts,);
    };

    const run = await runExternal(["rtk", "status",], { spawn, cwd: link, allowedRoot: root, },);

    expect(run.code,).toBe(0,);
    const childCwd = fake.calls()?.cwd;
    expect(childCwd,).toBe(realpathSync(real,),);
    // The child cwd still lands inside the allowed root after the swap.
    expect(realpathSync(childCwd!,).startsWith(`${realpathSync(root,)}${sep}`,),).toBe(true,);
  });

  it("reports no truncation for output of exactly the cap", async () => {
    const fake = fakeSpawn({ stdout: "a".repeat(MAX_EXTERNAL_OUTPUT_BYTES,), },);

    const run = await runExternal(["rtk", "status",], { spawn: fake.spawn, cwd: "/repo", },);

    expect(run.stdout.length,).toBe(MAX_EXTERNAL_OUTPUT_BYTES,);
    expect(run.truncated,).toBe(false,);
  });

  it("reports truncation once the cap cuts the output", async () => {
    const fake = fakeSpawn({ stdout: "a".repeat(MAX_EXTERNAL_OUTPUT_BYTES + 1,), },);

    const run = await runExternal(["rtk", "status",], { spawn: fake.spawn, cwd: "/repo", },);

    expect(run.stdout.length,).toBe(MAX_EXTERNAL_OUTPUT_BYTES,);
    expect(run.truncated,).toBe(true,);
  });
});
