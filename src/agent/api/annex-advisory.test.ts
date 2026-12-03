// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Advisory-only annex probe: a non-annex repo never spawns git, a clean
 * annex repo reports nothing dropped, dropped content is reported with a
 * bounded sample, and every probe failure degrades to a note.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { ANNEX_SAMPLE_LIMIT, probeAnnexAdvisory, } from "./annex-advisory";

const temps: string[] = [];

/** @returns a temp dir removed after the test. */
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "loop-lore-annex-",),);
  temps.push(dir,);
  return dir;
}

/** @param repoRoot - repo root
 *  @returns the repo root, whose git dir holds an `annex` store. */
async function annexRepo(repoRoot: string,): Promise<string> {
  await mkdir(join(repoRoot, ".git", "annex",), { recursive: true, },);
  return repoRoot;
}

/** @param result - the fake runner's answer
 *  @returns a runner recording every invocation. */
function fakeRunner(
  result: { code?: number; detail?: string; stdout?: string },
): {
  calls: string[][];
  run: (cwd: string, args: string[],) => Promise<{ code: number; detail: string; stdout: string }>;
} {
  const calls: string[][] = [];
  return {
    calls,
    run: async (_cwd, args,) => {
      calls.push(args,);
      return {
        code: result.code ?? 0,
        detail: result.detail ?? "",
        stdout: result.stdout ?? "",
      };
    },
  };
}

afterEach(async () => {
  for (const dir of temps.splice(0,)) {
    await rm(dir, { recursive: true, force: true, },);
  }
},);

describe("probeAnnexAdvisory", () => {
  test("a repo without an annex store never spawns git", async () => {
    const repo = await tempDir();
    await mkdir(join(repo, ".git",), { recursive: true, },);
    const runner = fakeRunner({ stdout: "a.bin\n", },);

    const advisory = await probeAnnexAdvisory({ repoRoot: repo, runGit: runner.run, },);

    expect(advisory,).toBeNull();
    expect(runner.calls,).toEqual([],);
  });

  test("a clean annex repo reports nothing dropped", async () => {
    const repo = await annexRepo(await tempDir(),);
    const runner = fakeRunner({ stdout: "", },);

    const advisory = await probeAnnexAdvisory({ repoRoot: repo, runGit: runner.run, },);

    expect(advisory?.dropped,).toBe(0,);
    expect(advisory?.sample,).toEqual([],);
    expect(advisory?.note,).toBeUndefined();
    expect(runner.calls.length,).toBe(1,);
  });

  test("dropped annexed content is reported with a bounded sample", async () => {
    const repo = await annexRepo(await tempDir(),);
    const files = Array.from({ length: ANNEX_SAMPLE_LIMIT + 2, }, (_value, index,) => `file-${index}.bin`,);
    const runner = fakeRunner({ stdout: `${files.join("\n",)}\n`, },);

    const advisory = await probeAnnexAdvisory({ repoRoot: repo, runGit: runner.run, },);

    expect(advisory?.dropped,).toBe(files.length,);
    expect(advisory?.sample.length,).toBe(ANNEX_SAMPLE_LIMIT,);
    expect(advisory?.sample[0],).toBe("file-0.bin",);
    expect(advisory?.note,).toBeUndefined();
  });

  test("a failing probe degrades to a note", async () => {
    const repo = await annexRepo(await tempDir(),);
    const runner = fakeRunner({ code: 1, detail: "git-annex: command not found", },);

    const advisory = await probeAnnexAdvisory({ repoRoot: repo, runGit: runner.run, },);

    expect(advisory?.note,).toContain("exit 1",);
    expect(advisory?.note,).toContain("git-annex: command not found",);
    expect(advisory?.dropped,).toBe(0,);
  });

  test("a throwing runner degrades to a note", async () => {
    const repo = await annexRepo(await tempDir(),);

    const advisory = await probeAnnexAdvisory({
      repoRoot: repo,
      runGit: async () => {
        throw new Error("spawn failed",);
      },
    },);

    expect(advisory?.note,).toContain("annex probe failed",);
    expect(advisory?.note,).toContain("spawn failed",);
  });

  test("a linked worktree finds the annex store in the common git dir", async () => {
    const main = await tempDir();
    const gitDir = join(main, ".git",);
    await mkdir(join(gitDir, "worktrees", "agent",), { recursive: true, },);
    await mkdir(join(gitDir, "annex",), { recursive: true, },);
    await writeFile(join(gitDir, "worktrees", "agent", "commondir",), "../..\n",);

    const worktree = join(main, "wt",);
    await mkdir(worktree, { recursive: true, },);
    await writeFile(join(worktree, ".git",), `gitdir: ${join(gitDir, "worktrees", "agent",)}\n`,);

    const runner = fakeRunner({ stdout: "missing.bin\n", },);
    const advisory = await probeAnnexAdvisory({ repoRoot: worktree, runGit: runner.run, },);

    expect(runner.calls.length,).toBe(1,);
    expect(advisory?.dropped,).toBe(1,);
    expect(advisory?.sample,).toEqual(["missing.bin",],);
  });
});
