// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, } from "node:os";
import { basename, join, } from "node:path";
import { collectWorktreeStatus, WorktreeStatusError, type WorktreeStatusOptions, } from "./worktree-status";
import {
  canonicalReal,
  collectWorktreeGit,
  isPathInside,
  listEnrolledWorktrees,
  parsePorcelainStatus,
  readConfiguredBase,
  REF_RE,
  runGitReadOnly,
} from "./worktree-status-git";
import { defaultPidAlive, readCheckReport, readFinalizeLock, readLedger, } from "./worktree-status-ledger";
import {
  deriveWorktreeState,
  isPreflightAction,
  nextActionFor,
  preflightSpawn,
  preflightWorktree,
} from "./worktree-status-preflight";
import { probeGpgWarmth, readSlotOccupancy, } from "./worktree-status-runtime";
import { type ReadOnlyGit, STATE_PRIORITY, } from "./worktree-status-types";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0,)) {
    rmSync(dir, { recursive: true, force: true, },);
  }
},);

function tempDir(prefix: string,): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix,),),);
  scratch.push(dir,);
  return dir;
}

interface Fixture {
  root: string;
  feature: string;
  slots: string;
}

function makeFixture(): Fixture {
  const root = tempDir("wt-status-",);
  const feature = join(root, "tree", "feature-1",);
  const slots = join(root, "slots",);
  mkdirSync(join(root, ".git",), { recursive: true, },);
  mkdirSync(join(feature, ".git",), { recursive: true, },);
  mkdirSync(slots, { recursive: true, },);
  return { root, feature, slots, };
}

interface FakeGitOpts {
  porcelain: string;
  status?: Record<string, string>;
  counts?: Record<string, string>;
  gitDirs?: Record<string, string>;
}

function fakeGit(opts: FakeGitOpts,): ReadOnlyGit {
  return async (cwd, args,) => {
    if (args[0] === "worktree" && args[1] === "list") {
      return { code: 0, stdout: opts.porcelain, stderr: "", };
    }

    if (args[0] === "status") { return { code: 0, stdout: opts.status?.[cwd] ?? "", stderr: "", }; }
    if (args[0] === "rev-list") { return { code: 0, stdout: opts.counts?.[cwd] ?? "0\t0\n", stderr: "", }; }
    if (args[0] === "rev-parse" && args[1] === "--git-dir") {
      return { code: 0, stdout: `${opts.gitDirs?.[cwd] ?? join(cwd, ".git",)}\n`, stderr: "", };
    }

    return { code: 1, stdout: "", stderr: "unexpected git command", };
  };
}

function porcelain(root: string, feature: string, extra = "",): string {
  return `worktree ${root}\nHEAD ${"a".repeat(40,)}\nbranch refs/heads/dev\n\nworktree ${feature}\nHEAD ${
    "b".repeat(40,)
  }\nbranch refs/heads/feature-1\n${extra}`;
}

function statusOpts(
  fixture: Fixture,
  git: ReadOnlyGit,
  overrides: Partial<WorktreeStatusOptions> = {},
): WorktreeStatusOptions {
  return {
    repoRoot: fixture.root,
    git,
    gpgProbe: () => ({ state: "warm" as const, }),
    isPidAlive: () => true,
    admission: { inUse: 0, ceiling: null, },
    checkSlotDir: fixture.slots,
    availableMemMb: 8_192,
    activeAgentWorktrees: 0,
    now: () => Date.parse("2026-12-31T12:00:00.000Z",),
    ...overrides,
  };
}

async function expectStatusError(promise: Promise<unknown>, status: number,): Promise<void> {
  try {
    await promise;
    throw new Error("expected WorktreeStatusError",);
  } catch (error) {
    expect(error,).toBeInstanceOf(WorktreeStatusError,);
    expect((error as WorktreeStatusError).status,).toBe(status,);
  }
}

describe("worktree status collection", () => {
  test("clean worktree is ready and filter matches name/branch", async () => {
    const fixture = makeFixture();
    const git = fakeGit({ porcelain: porcelain(fixture.root, fixture.feature,), },);
    const report = await collectWorktreeStatus(statusOpts(fixture, git,),);
    expect(report.repoRoot,).toBe(fixture.root,);
    expect(report.base,).toBe("dev",);
    const wt = report.worktrees.find((item,) => item.name === "feature-1")!;
    expect(wt.state,).toBe("ready",);
    expect(wt.clean,).toBe(true,);
    expect(wt.dirty,).toEqual({ staged: 0, unstaged: 0, untracked: 0, total: 0, },);
    expect(wt.ahead,).toBe(0,);
    expect(wt.behind,).toBe(0,);
    expect(wt.blockers,).toEqual([],);
    expect(wt.nextAction,).toContain("ready",);

    const filtered = await collectWorktreeStatus(statusOpts(fixture, git, { worktree: "feature-1", },),);
    expect(filtered.worktrees.map((item,) => item.name),).toEqual(["feature-1",],);
    const byPath = await collectWorktreeStatus(statusOpts(fixture, git, { worktree: fixture.feature, },),);
    expect(byPath.worktrees.map((item,) => item.name),).toEqual(["feature-1",],);
  });

  test("dirty counts, ahead and behind are parsed and drive state/preflight", async () => {
    const fixture = makeFixture();
    const git = fakeGit({
      porcelain: porcelain(fixture.root, fixture.feature,),
      status: { [fixture.feature]: " M a.txt\n?? b.txt\nA  c.txt\n", },
      counts: { [fixture.feature]: "3\t2\n", },
    },);

    const report = await collectWorktreeStatus(statusOpts(fixture, git,),);
    const wt = report.worktrees.find((item,) => item.name === "feature-1")!;
    expect(wt.dirty,).toEqual({ staged: 1, unstaged: 1, untracked: 1, total: 3, },);
    expect(wt.ahead,).toBe(2,);
    expect(wt.behind,).toBe(3,);
    expect(wt.state,).toBe("dirty",);
    expect(wt.blockers,).toEqual(["dirty", "behind",],);

    const finalize = preflightWorktree(report, wt, "finalize",);
    expect(finalize.ok,).toBe(false,);
    expect(finalize.state,).toBe("dirty",);
    expect(finalize.blockers[0],).toEqual({
      state: "dirty",
      message: "worktree has 3 uncommitted change(s)",
    },);

    const commit = preflightWorktree(report, wt, "commit",);
    expect(commit.ok,).toBe(true,);
    expect(commit.warnings,).toContain("uncommitted changes are the commit payload",);
  });

  test("behind-only worktree reports behind and finalize warns instead of refusing", async () => {
    const fixture = makeFixture();
    const git = fakeGit({
      porcelain: porcelain(fixture.root, fixture.feature,),
      counts: { [fixture.feature]: "2\t1\n", },
    },);

    const report = await collectWorktreeStatus(statusOpts(fixture, git,),);
    const wt = report.worktrees.find((item,) => item.name === "feature-1")!;
    expect(wt.ahead,).toBe(1,);
    expect(wt.behind,).toBe(2,);
    expect(wt.state,).toBe("behind",);
    expect(wt.blockers,).toEqual(["behind",],);
    const preflight = preflightWorktree(report, wt, "finalize",);
    expect(preflight.ok,).toBe(true,);
    expect(preflight.state,).toBe("behind",);
    expect(preflight.warnings[0],).toContain("behind dev by 2",);
    expect(preflight.nextAction,).toContain("behind dev by 2",);
  });

  test("in-progress rebase wins state priority and refuses preflight", async () => {
    const fixture = makeFixture();
    mkdirSync(join(fixture.feature, ".git", "rebase-merge",), { recursive: true, },);
    const git = fakeGit({ porcelain: porcelain(fixture.root, fixture.feature,), },);
    const report = await collectWorktreeStatus(statusOpts(fixture, git,),);
    const wt = report.worktrees.find((item,) => item.name === "feature-1")!;
    expect(wt.rebaseInProgress,).toBe(true,);
    expect(wt.state,).toBe("rebase-in-progress",);
    const preflight = preflightWorktree(report, wt, "finalize",);
    expect(preflight.ok,).toBe(false,);
    expect(preflight.blockers[0]?.state,).toBe("rebase-in-progress",);
  });

  test("active finalize lock + queue + ledger block and show recency", async () => {
    const fixture = makeFixture();
    writeFileSync(join(fixture.root, ".worktree-finalize.lock",), `${process.pid}\n`,);
    mkdirSync(join(fixture.root, ".worktree-finalize.lock.queue", `000001-${process.pid}`,), {
      recursive: true,
    },);

    mkdirSync(join(fixture.root, "tree",), { recursive: true, },);
    writeFileSync(
      join(fixture.root, "tree", ".ledger.jsonl",),
      `${
        JSON.stringify({
          v: 1,
          ts: "2026-12-31T11:59:00.000Z",
          pid: process.pid,
          cmd: "finalize",
          branch: "feature-1",
          state: "in-progress",
          seq: 5,
          run: "run-1",
        },)
      }\n`,
    );

    const git = fakeGit({ porcelain: porcelain(fixture.root, fixture.feature,), },);
    const report = await collectWorktreeStatus(statusOpts(fixture, git,),);
    expect(report.activeFinalize,).toMatchObject({
      pid: process.pid,
      run: "run-1",
      branch: "feature-1",
      queued: 1,
      held: true,
    },);

    const wt = report.worktrees.find((item,) => item.name === "feature-1")!;
    expect(wt.state,).toBe("active-finalize",);
    expect(wt.activeFinalize?.run,).toBe("run-1",);
    expect(wt.ledger,).toMatchObject({
      present: true,
      recent: true,
      lastAt: "2026-12-31T11:59:00.000Z",
      lastSeq: 5,
      lastCmd: "finalize",
      lastState: "in-progress",
    },);

    const preflight = preflightWorktree(report, wt, "finalize",);
    expect(preflight.ok,).toBe(false,);
    expect(preflight.blockers[0]?.state,).toBe("active-finalize",);
    expect(preflight.nextAction,).toContain("active finalize",);
    expect(readFinalizeLock(fixture.root, () => true,),).toMatchObject({
      lockAlive: true,
      pid: process.pid,
      queued: 1,
    },);
  });

  test("stale finalize lock with dead pid is ignored", async () => {
    const fixture = makeFixture();
    writeFileSync(join(fixture.root, ".worktree-finalize.lock",), "424242\n",);
    const git = fakeGit({ porcelain: porcelain(fixture.root, fixture.feature,), },);
    const report = await collectWorktreeStatus(
      statusOpts(fixture, git, { isPidAlive: () => false, },),
    );

    expect(report.activeFinalize,).toBeNull();
    const wt = report.worktrees.find((item,) => item.name === "feature-1")!;
    expect(wt.state,).toBe("ready",);
  });

  test("slot-busy comes from admission/check/worktree occupancy and refuses preflight", async () => {
    const fixture = makeFixture();
    const git = fakeGit({ porcelain: porcelain(fixture.root, fixture.feature,), },);
    const report = await collectWorktreeStatus(
      statusOpts(fixture, git, { admission: { inUse: 1, ceiling: 1, }, },),
    );

    const wt = report.worktrees.find((item,) => item.name === "feature-1")!;
    expect(report.slots.admission.busy,).toBe(true,);
    expect(report.slots.busy,).toBe(true,);
    expect(wt.state,).toBe("slot-busy",);
    const preflight = preflightWorktree(report, wt, "finalize",);
    expect(preflight.ok,).toBe(false,);
    expect(preflight.blockers[0]?.state,).toBe("slot-busy",);

    mkdirSync(join(fixture.slots, "0",), { recursive: true, },);
    const occupancy = readSlotOccupancy({
      admission: { inUse: 0, ceiling: null, },
      checkSlotDir: fixture.slots,
      availableMemMb: 4_096,
      activeAgentWorktrees: 10,
    },);

    expect(occupancy.checkSlots,).toEqual({ occupied: 1, capacity: 1, busy: true, },);
    expect(occupancy.agentWorktrees.busy,).toBe(true,);
    expect(occupancy.busy,).toBe(true,);
  });

  test("gpg-cold blocks worktree and spawn preflight", async () => {
    const fixture = makeFixture();
    const git = fakeGit({ porcelain: porcelain(fixture.root, fixture.feature,), },);
    const report = await collectWorktreeStatus(
      statusOpts(fixture, git, { gpgProbe: () => ({ state: "cold", reason: "cache-cold", }), },),
    );

    const wt = report.worktrees.find((item,) => item.name === "feature-1")!;
    expect(report.gpg.state,).toBe("cold",);
    expect(wt.state,).toBe("gpg-cold",);
    const preflight = preflightWorktree(report, wt, "finalize",);
    expect(preflight.ok,).toBe(false,);
    expect(preflight.blockers[0]?.state,).toBe("gpg-cold",);
    expect(preflight.nextAction,).toContain("giwt gpg-unlock",);
    const spawn = preflightSpawn(report, { branch: "new-x", },);
    expect(spawn.ok,).toBe(false,);
    expect(spawn.state,).toBe("gpg-cold",);
  });

  test("last check report is digested without leaking non-summary content", async () => {
    const fixture = makeFixture();
    mkdirSync(join(fixture.feature, ".tmp",), { recursive: true, },);
    writeFileSync(
      join(fixture.feature, ".tmp", "check-report.json",),
      JSON.stringify({
        passed: true,
        exitCode: 0,
        runId: "run-9",
        branch: "feature-1",
        gitHead: "abc123",
        generatedAt: "2026-12-31T11:00:00.000Z",
        summary: { total: 12, passed: 10, failed: 1, skipped: 1, advisory: 0, durationMs: 5_000, },
        checks: [{ output: "TOP_SECRET", },],
        secret: "TOP_SECRET",
      },),
    );

    const digest = readCheckReport(fixture.feature,);
    expect(digest,).toMatchObject({
      pointer: ".tmp/check-report.json",
      passed: true,
      exitCode: 0,
      runId: "run-9",
      summary: { total: 12, passed: 10, failed: 1, skipped: 1, advisory: 0, durationMs: 5_000, },
    },);

    expect(JSON.stringify(digest,),).not.toContain("TOP_SECRET",);
    const git = fakeGit({ porcelain: porcelain(fixture.root, fixture.feature,), },);
    const report = await collectWorktreeStatus(statusOpts(fixture, git,),);
    expect(report.worktrees.find((item,) => item.name === "feature-1")?.lastCheck,).toEqual(digest,);
    expect(JSON.stringify(report,),).not.toContain("TOP_SECRET",);
  });

  test("confinement: symlinked worktree, check report and ledger escapes are rejected", async () => {
    const fixture = makeFixture();
    const outside = tempDir("wt-outside-",);
    const escapeLink = join(fixture.root, "tree", "escape",);
    mkdirSync(join(fixture.root, "tree",), { recursive: true, },);
    symlinkSync(outside, escapeLink,);
    const git = fakeGit({
      porcelain: porcelain(
        fixture.root,
        fixture.feature,
        `\nworktree ${escapeLink}\nHEAD ${"c".repeat(40,)}\nbranch refs/heads/escape\n`,
      ),
    },);

    const listed = await listEnrolledWorktrees(fixture.root, git,);
    expect(listed.errors,).toContain("skipped symlinked worktree path",);
    expect(listed.worktrees.map((item,) => item.name),).toEqual([basename(fixture.root,), "feature-1",],);

    await expectStatusError(
      collectWorktreeStatus(statusOpts(fixture, git, { worktree: "../outside", },),),
      400,
    );

    await expectStatusError(
      collectWorktreeStatus(statusOpts(fixture, git, { worktree: join(outside, "elsewhere",), },),),
      404,
    );

    await expectStatusError(
      collectWorktreeStatus(statusOpts(fixture, git, { worktree: "escape", },),),
      404,
    );

    writeFileSync(join(outside, "check-report.json",), JSON.stringify({ passed: true, secret: "OUTSIDE", },),);
    symlinkSync(outside, join(fixture.feature, ".tmp",),);
    expect(readCheckReport(fixture.feature,),).toBeNull();

    writeFileSync(
      join(outside, ".ledger.jsonl",),
      `${
        JSON.stringify({
          ts: "2026-12-31T11:59:00.000Z",
          pid: process.pid,
          cmd: "finalize",
          branch: "feature-1",
          state: "in-progress",
          run: "escaped",
        },)
      }\n`,
    );

    symlinkSync(join(outside, ".ledger.jsonl",), join(fixture.root, "tree", ".ledger.jsonl",),);
    const ledger = readLedger(fixture.root,);
    expect(ledger.present,).toBe(false,);
    expect(JSON.stringify(ledger,),).not.toContain("OUTSIDE",);
  });

  test("git directory escape marks the worktree unknown", async () => {
    const fixture = makeFixture();
    const git = fakeGit({
      porcelain: porcelain(fixture.root, fixture.feature,),
      gitDirs: { [fixture.feature]: "/", },
    },);

    const report = await collectWorktreeStatus(statusOpts(fixture, git,),);
    const wt = report.worktrees.find((item,) => item.name === "feature-1")!;
    expect(wt.state,).toBe("unknown",);
    expect(wt.error,).toContain("escapes repository root",);
    expect(preflightWorktree(report, wt, "finalize",).ok,).toBe(false,);
  });

  test("default gpg probe reports cold and never exposes credentials", async () => {
    const fixture = makeFixture();
    expect(await probeGpgWarmth(fixture.root, 1_000,),).toEqual({
      state: "cold",
      reason: "no-credentials",
    },);

    writeFileSync(
      join(fixture.root, ".credentials.env",),
      `AGENT_GPG_KEY_ID=${"A".repeat(40,)}\nAGENT_GPG_PASSPHRASE=SUPER_SECRET_VALUE\n`,
    );

    const warmth = await probeGpgWarmth(fixture.root, 1_000,);
    expect(warmth.state,).not.toBe("warm",);
    const serialized = JSON.stringify(warmth,);
    expect(serialized,).not.toContain("AAAA",);
    expect(serialized,).not.toContain("SUPER_SECRET_VALUE",);
  });

  test("spawn preflight refuses branch collisions and busy slots", async () => {
    const fixture = makeFixture();
    const git = fakeGit({ porcelain: porcelain(fixture.root, fixture.feature,), },);
    const report = await collectWorktreeStatus(statusOpts(fixture, git,),);
    expect(preflightSpawn(report, { branch: "new-x", },).ok,).toBe(true,);
    const collision = preflightSpawn(report, { branch: "feature-1", },);
    expect(collision.ok,).toBe(false,);
    expect(collision.state,).toBe("branch-in-use",);
    const busy = preflightSpawn(
      { ...report, slots: { ...report.slots, busy: true, }, },
      { branch: "new-x", },
    );

    expect(busy.ok,).toBe(false,);
    expect(busy.state,).toBe("slot-busy",);
  });

  test("parsePorcelainStatus tallies staged/unstaged/untracked/conflict lines", () => {
    expect(parsePorcelainStatus(" M a\nM  b\n?? c\nUU d\n",),).toEqual({
      staged: 2,
      unstaged: 2,
      untracked: 1,
      total: 5,
    },);
  });
});

function runGit(cwd: string, args: string[],): string {
  const result = Bun.spawnSync(["git", ...args,], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  },);

  if (result.exitCode !== 0) {
    throw new Error(`fixture git failed: ${result.stderr.toString()}`,);
  }

  return result.stdout.toString().trim();
}

describe("worktree status against a real git fixture", () => {
  test("clean, ahead, behind, dirty and rebase-in-progress are derived from git", async () => {
    const root = tempDir("wt-real-",);
    const slots = join(root, "slots",);
    mkdirSync(slots, { recursive: true, },);
    runGit(root, ["init", "-q", "-b", "dev",],);
    writeFileSync(join(root, "README.md",), "base\n",);
    runGit(root, ["add", "README.md",],);
    runGit(root, ["commit", "-q", "-m", "base",],);
    mkdirSync(join(root, "tree",), { recursive: true, },);
    const feature = join(root, "tree", "feature-real",);
    runGit(root, ["worktree", "add", "-q", "-b", "feature-real", feature, "dev",],);
    const opts = (): WorktreeStatusOptions => ({
      repoRoot: root,
      gpgProbe: () => ({ state: "warm" as const, }),
      admission: { inUse: 0, ceiling: null, },
      checkSlotDir: slots,
      availableMemMb: 8_192,
      activeAgentWorktrees: 0,
      now: () => Date.parse("2026-12-31T12:00:00.000Z",),
    });

    let report = await collectWorktreeStatus(opts(),);
    let wt = report.worktrees.find((item,) => item.name === "feature-real")!;
    expect(wt.state,).toBe("ready",);
    expect(wt.ahead,).toBe(0,);
    expect(wt.behind,).toBe(0,);

    writeFileSync(join(feature, "new.txt",), "x\n",);
    runGit(feature, ["add", "new.txt",],);
    runGit(feature, ["commit", "-q", "-m", "feature commit",],);
    report = await collectWorktreeStatus(opts(),);
    wt = report.worktrees.find((item,) => item.name === "feature-real")!;
    expect(wt.state,).toBe("ready",);
    expect(wt.ahead,).toBe(1,);
    expect(wt.behind,).toBe(0,);

    writeFileSync(join(root, "dev.txt",), "y\n",);
    runGit(root, ["add", "dev.txt",],);
    runGit(root, ["commit", "-q", "-m", "dev commit",],);
    report = await collectWorktreeStatus(opts(),);
    wt = report.worktrees.find((item,) => item.name === "feature-real")!;
    expect(wt.state,).toBe("behind",);
    expect(wt.ahead,).toBe(1,);
    expect(wt.behind,).toBe(1,);

    writeFileSync(join(feature, "new.txt",), "changed\n",);
    report = await collectWorktreeStatus(opts(),);
    wt = report.worktrees.find((item,) => item.name === "feature-real")!;
    expect(wt.state,).toBe("dirty",);
    expect(wt.clean,).toBe(false,);
    expect(wt.dirty.unstaged,).toBe(1,);

    mkdirSync(join(root, ".git", "worktrees", "feature-real", "rebase-merge",), { recursive: true, },);
    report = await collectWorktreeStatus(opts(),);
    wt = report.worktrees.find((item,) => item.name === "feature-real")!;
    expect(wt.state,).toBe("rebase-in-progress",);
    expect(wt.rebaseInProgress,).toBe(true,);
  });
});

describe("worktree status low-level helpers", () => {
  test("REF_RE accepts safe refs and rejects options or spaces", () => {
    expect(REF_RE.test("dev",),).toBe(true,);
    expect(REF_RE.test("feature/gates-fix",),).toBe(true,);
    expect(REF_RE.test("-evil",),).toBe(false,);
    expect(REF_RE.test("has space",),).toBe(false,);
  });

  test("canonicalReal resolves existing temp dirs and returns null for missing paths", () => {
    const dir = tempDir("wt-canon-",);
    expect(canonicalReal(dir,),).toBe(dir,);
    expect(canonicalReal(join(dir, "missing",),),).toBeNull();
  });

  test("isPathInside accepts root itself and descendants only", () => {
    expect(isPathInside("/repo", "/repo",),).toBe(true,);
    expect(isPathInside("/repo", "/repo/tree/a",),).toBe(true,);
    expect(isPathInside("/repo", "/repo-other/a",),).toBe(false,);
  });

  test("runGitReadOnly runs git read-only commands in cwd", async () => {
    const dir = tempDir("wt-git-read-",);
    const result = await runGitReadOnly(dir, ["--version",],);
    expect(result.code,).toBe(0,);
    expect(result.stdout,).toContain("git version",);
  });

  test("collectWorktreeGit reports dirty/ahead/behind and confined git dir", async () => {
    const fixture = makeFixture();
    const git = fakeGit({
      porcelain: porcelain(fixture.root, fixture.feature,),
      status: { [fixture.feature]: " M a.txt\n?? b.txt\n", },
      counts: { [fixture.feature]: "3\t2\n", },
      gitDirs: { [fixture.feature]: join(fixture.feature, ".git",), },
    },);

    const facts = await collectWorktreeGit({
      cwd: fixture.feature,
      base: "dev",
      canonicalRepoRoot: fixture.root,
      git,
    },);

    expect(facts.dirty,).toEqual({ staged: 0, unstaged: 1, untracked: 1, total: 2, },);
    expect(facts.clean,).toBe(false,);
    expect(facts.ahead,).toBe(2,);
    expect(facts.behind,).toBe(3,);
    expect(facts.rebaseInProgress,).toBe(false,);
    expect(facts.error,).toBeUndefined();
  });

  test("collectWorktreeGit refuses a git dir that escapes the repo root", async () => {
    const fixture = makeFixture();
    const outside = tempDir("wt-outside-",);
    const git = fakeGit({
      porcelain: porcelain(fixture.root, fixture.feature,),
      gitDirs: { [fixture.feature]: outside, },
    },);

    const facts = await collectWorktreeGit({
      cwd: fixture.feature,
      base: "dev",
      canonicalRepoRoot: fixture.root,
      git,
    },);

    expect(facts.error,).toBe("git directory escapes repository root",);
  });

  test("readConfiguredBase reads [branches] root and falls back to dev", () => {
    const dir = tempDir("wt-base-",);
    expect(readConfiguredBase(dir,),).toBe("dev",);
    writeFileSync(join(dir, "giwt.toml",), '[branches]\nroot = "main"\n',);
    expect(readConfiguredBase(dir,),).toBe("main",);
    writeFileSync(join(dir, "giwt.toml",), '[branches]\nroot = "../escape"\n',);
    expect(readConfiguredBase(dir,),).toBe("dev",);
  });

  test("defaultPidAlive recognizes the current process and rejects invalid pids", () => {
    expect(defaultPidAlive(process.pid,),).toBe(true,);
    expect(defaultPidAlive(0,),).toBe(false,);
    expect(defaultPidAlive(-1,),).toBe(false,);
  });

  test("STATE_PRIORITY orders blockers by refusal priority", () => {
    expect(STATE_PRIORITY,).toEqual([
      "unknown",
      "rebase-in-progress",
      "active-finalize",
      "dirty",
      "slot-busy",
      "gpg-cold",
      "behind",
      "branch-in-use",
    ],);
  });

  test("deriveWorktreeState surfaces every blocker in priority order", () => {
    const derived = deriveWorktreeState({
      error: "boom",
      rebaseInProgress: true,
      activeFinalize: { pid: 42, run: "run-1", branch: "feature-1", queued: 0, held: true, },
      dirty: { staged: 1, unstaged: 1, untracked: 1, total: 3, },
      slots: {
        admission: { inUse: 1, ceiling: 2, busy: true, },
        checkSlots: { occupied: 1, capacity: 1, busy: true, },
        agentWorktrees: { active: 0, max: 1, busy: false, },
        busy: true,
      },
      gpg: { state: "cold", },
      behind: 2,
    },);

    expect(derived.state,).toBe("unknown",);
    expect(derived.blockers,).toEqual([
      "unknown",
      "rebase-in-progress",
      "active-finalize",
      "dirty",
      "slot-busy",
      "gpg-cold",
      "behind",
    ],);

    const ready = deriveWorktreeState({
      rebaseInProgress: false,
      activeFinalize: null,
      dirty: { staged: 0, unstaged: 0, untracked: 0, total: 0, },
      slots: {
        admission: { inUse: 0, ceiling: null, busy: false, },
        checkSlots: { occupied: 0, capacity: 1, busy: false, },
        agentWorktrees: { active: 0, max: 1, busy: false, },
        busy: false,
      },
      gpg: { state: "warm", },
      behind: 0,
    },);

    expect(ready,).toEqual({ state: "ready", blockers: [], },);
  });

  test("isPreflightAction accepts known actions only", () => {
    for (const action of ["finalize", "commit", "check", "spawn",]) {
      expect(isPreflightAction(action,),).toBe(true,);
    }

    expect(isPreflightAction("delete",),).toBe(false,);
  });

  test("nextActionFor returns actionable hints per state", () => {
    expect(nextActionFor("ready",),).toBe("ready — no blockers",);
    expect(nextActionFor("dirty", { name: "wt-1", },),).toContain("wt-1",);
    expect(nextActionFor("behind", { base: "main", behind: 3, },),).toContain("behind main by 3",);
    expect(
      nextActionFor("active-finalize", {
        activeFinalize: { pid: 99, run: null, branch: null, queued: 0, held: true, },
      },),
    ).toContain("pid 99",);

    expect(nextActionFor("gpg-cold",),).toContain("gpg-unlock",);
  });
});
