// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct coverage for pure worktree-status exports that the aggregate route
 * tests do not reach: state derivation, operator hints, ledger line parsing,
 * pid liveness, configured base resolution and injectable git collection.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { collectWorktreeGit, readConfiguredBase, } from "./worktree-status-git";
import { defaultPidAlive, parseLedgerLine, } from "./worktree-status-ledger";
import {
  deriveWorktreeState,
  isPreflightAction,
  nextActionFor,
  type StateFacts,
} from "./worktree-status-preflight";
import type { GitResult, ReadOnlyGit, } from "./worktree-status-types";

const cleanFacts: StateFacts = {
  rebaseInProgress: false,
  activeFinalize: null,
  dirty: { staged: 0, unstaged: 0, untracked: 0, total: 0, },
  slots: {
    busy: false,
    admission: { inUse: 0, ceiling: null, busy: false, },
    checkSlots: { occupied: 0, capacity: 1, busy: false, },
    agentWorktrees: { active: 0, max: 1, busy: false, },
  },
  gpg: { state: "warm", },
  behind: null,
};

function fakeGit(results: Record<string, GitResult>,): ReadOnlyGit {
  return async (_cwd, args,) => {
    const key = args.join(" ",);
    const hit = results[key];
    if (hit === undefined) { throw new Error(`unexpected git call: ${key}`,); }
    return hit;
  };
}

function gitDirResult(dir: string,): GitResult {
  return { code: 0, stdout: dir, stderr: "", };
}

describe("deriveWorktreeState", () => {
  test("clean facts derive ready with no blockers", () => {
    expect(deriveWorktreeState(cleanFacts,),).toEqual({
      state: "ready",
      blockers: [],
    },);
  });

  test("error dominates every other condition", () => {
    const result = deriveWorktreeState({
      ...cleanFacts,
      error: "collector blew up",
      rebaseInProgress: true,
      dirty: { staged: 1, unstaged: 0, untracked: 0, total: 1, },
    },);

    expect(result.state,).toBe("unknown",);
    expect(result.blockers,).toEqual(["unknown", "rebase-in-progress", "dirty",],);
  });

  test("refusal-priority order is preserved in the blocker list", () => {
    const result = deriveWorktreeState({
      ...cleanFacts,
      rebaseInProgress: true,
      activeFinalize: { pid: 42, run: "r1", branch: "wt", queued: 0, held: false, },
      dirty: { staged: 0, unstaged: 0, untracked: 2, total: 2, },
      slots: {
        busy: true,
        admission: { inUse: 1, ceiling: 1, busy: true, },
        checkSlots: { occupied: 1, capacity: 1, busy: true, },
        agentWorktrees: { active: 1, max: 1, busy: true, },
      },
      gpg: { state: "cold", },
      behind: 3,
    },);

    expect(result.state,).toBe("rebase-in-progress",);
    expect(result.blockers,).toEqual([
      "rebase-in-progress",
      "active-finalize",
      "dirty",
      "slot-busy",
      "gpg-cold",
      "behind",
    ],);
  });

  test("zero behind and warm gpg are not blockers", () => {
    const result = deriveWorktreeState({ ...cleanFacts, behind: 0, gpg: { state: "skipped", }, },);
    expect(result.state,).toBe("ready",);
    expect(result.blockers,).toEqual([],);
  });
});

describe("nextActionFor", () => {
  test("ready state says so", () => {
    expect(nextActionFor("ready",),).toBe("ready — no blockers",);
  });

  test("dirty hint names the worktree", () => {
    expect(nextActionFor("dirty", { name: "wt-x", },),).toContain("wt-x",);
    expect(nextActionFor("dirty",),).toContain("the worktree",);
  });

  test("behind hint carries base and count, defaulting when absent", () => {
    expect(nextActionFor("behind", { base: "main", behind: 5, },),).toContain("behind main by 5",);
    expect(nextActionFor("behind",),).toContain("behind base by 0",);
  });

  test("active-finalize hint cites the pid when known", () => {
    expect(
      nextActionFor("active-finalize", {
        activeFinalize: { pid: 99, run: "r2", branch: "b", queued: 0, held: false, },
      },),
    ).toContain("pid 99",);

    expect(nextActionFor("active-finalize",),).not.toContain("pid",);
  });

  test("every state maps to a non-empty hint", () => {
    for (
      const state of [
        "ready",
        "dirty",
        "behind",
        "rebase-in-progress",
        "active-finalize",
        "slot-busy",
        "gpg-cold",
        "branch-in-use",
        "unknown",
      ] as const
    ) {
      expect(nextActionFor(state,).length,).toBeGreaterThan(0,);
    }
  });
});

describe("isPreflightAction", () => {
  test("accepts the four supported actions", () => {
    for (const action of ["finalize", "commit", "check", "spawn",]) {
      expect(isPreflightAction(action,),).toBe(true,);
    }
  });

  test("rejects other casings, padded and empty values", () => {
    for (const action of ["Finalize", " finalize", "finalizes", "", "merge",]) {
      expect(isPreflightAction(action,),).toBe(false,);
    }
  });
});

describe("defaultPidAlive", () => {
  test("non-positive and non-integer pids are dead without signalling", () => {
    expect(defaultPidAlive(0,),).toBe(false,);
    expect(defaultPidAlive(-1,),).toBe(false,);
    expect(defaultPidAlive(1.5,),).toBe(false,);
    expect(defaultPidAlive(Number.NaN,),).toBe(false,);
  });

  test("own process pid is alive", () => {
    expect(defaultPidAlive(process.pid,),).toBe(true,);
  });

  test("pid far above the pid range is dead", () => {
    expect(defaultPidAlive(2 ** 31 - 1,),).toBe(false,);
  });
});

describe("parseLedgerLine", () => {
  test("parses a full record into the narrow shape", () => {
    expect(
      parseLedgerLine(
        `{"ts":"2027-01-01T00:00:00Z","pid":123,"agent":"a1","cmd":"finalize","branch":"wt-x","msg":"go","state":"run","seq":7,"run":"r1"}`,
      ),
    ).toEqual({
      ts: "2027-01-01T00:00:00Z",
      pid: 123,
      agent: "a1",
      cmd: "finalize",
      branch: "wt-x",
      msg: "go",
      state: "run",
      seq: 7,
      run: "r1",
    },);
  });

  test("missing and wrong-typed fields become null; finite floats stay numbers", () => {
    expect(parseLedgerLine(`{"pid":"12","seq":1.5,"extra":true}`,),).toEqual({
      ts: null,
      pid: null,
      agent: null,
      cmd: null,
      branch: null,
      msg: null,
      state: null,
      seq: 1.5,
      run: null,
    },);
  });

  test("empty-string fields are not trusted", () => {
    const line = parseLedgerLine(`{"agent":"","msg":"keep"}`,);
    expect(line?.agent,).toBeNull();
    expect(line?.msg,).toBe("keep",);
  });

  test("non-JSON, non-object and array payloads yield null", () => {
    expect(parseLedgerLine("not json",),).toBeNull();
    expect(parseLedgerLine("42",),).toBeNull();
    expect(parseLedgerLine("null",),).toBeNull();
    expect(parseLedgerLine(`[1,2]`,),).toBeNull();
  });
});

describe("readConfiguredBase", () => {
  let dir = "";
  afterEach(() => {
    if (dir !== "") { rmSync(dir, { recursive: true, force: true, },); }
    dir = "";
  },);

  test("absent giwt.toml defaults to dev", () => {
    dir = mkdtempSync(join(tmpdir(), "wtbase-",),);
    expect(readConfiguredBase(dir,),).toBe("dev",);
  });

  test("reads root from the branches section", () => {
    dir = mkdtempSync(join(tmpdir(), "wtbase-",),);
    writeFileSync(join(dir, "giwt.toml",), `[other]\nroot = "oops"\n[branches]\nroot = "main"\n`,);
    expect(readConfiguredBase(dir,),).toBe("main",);
  });

  test("root outside the branches section is ignored", () => {
    dir = mkdtempSync(join(tmpdir(), "wtbase-",),);
    writeFileSync(join(dir, "giwt.toml",), `[paths]\nroot = "main"\n`,);
    expect(readConfiguredBase(dir,),).toBe("dev",);
  });

  test("traversal or flag-looking roots fall back to dev", () => {
    dir = mkdtempSync(join(tmpdir(), "wtbase-",),);
    writeFileSync(join(dir, "giwt.toml",), `[branches]\nroot = "../escape"\n`,);
    expect(readConfiguredBase(dir,),).toBe("dev",);

    writeFileSync(join(dir, "giwt.toml",), `[branches]\nroot = "--upload-pack=x"\n`,);
    expect(readConfiguredBase(dir,),).toBe("dev",);
  });
});

describe("collectWorktreeGit", () => {
  let dir = "";
  afterEach(() => {
    if (dir !== "") { rmSync(dir, { recursive: true, force: true, },); }
    dir = "";
  },);

  test("tallies dirty counts, ahead/behind and rebase state from a fake runner", async () => {
    dir = mkdtempSync(join(tmpdir(), "wtgit-",),);
    mkdirSync(join(dir, ".git", "rebase-merge",), { recursive: true, },);
    const git = fakeGit({
      "status --porcelain=v1 --untracked-files=normal": {
        code: 0,
        stdout: " M a.txt\n?? new.txt\nM  staged.txt",
        stderr: "",
      },
      "rev-list --left-right --count main...HEAD": { code: 0, stdout: "3\t7\n", stderr: "", },
      "rev-parse --git-dir": gitDirResult(join(dir, ".git",),),
    },);

    const facts = await collectWorktreeGit({ cwd: dir, base: "main", canonicalRepoRoot: dir, git, },);
    expect(facts.dirty,).toEqual({ staged: 1, unstaged: 1, untracked: 1, total: 3, },);
    expect(facts.clean,).toBe(false,);
    expect(facts.behind,).toBe(3,);
    expect(facts.ahead,).toBe(7,);
    expect(facts.rebaseInProgress,).toBe(true,);
    expect(facts.error,).toBeUndefined();
  });

  test("failed status reports status unavailable with empty counts", async () => {
    dir = mkdtempSync(join(tmpdir(), "wtgit-",),);
    const git = fakeGit({
      "status --porcelain=v1 --untracked-files=normal": { code: 128, stdout: "", stderr: "boom", },
      "rev-list --left-right --count main...HEAD": { code: 0, stdout: "0\t0\n", stderr: "", },
      "rev-parse --git-dir": { code: 1, stdout: "", stderr: "", },
    },);

    const facts = await collectWorktreeGit({ cwd: dir, base: "main", canonicalRepoRoot: dir, git, },);
    expect(facts,).toEqual({
      dirty: { staged: 0, unstaged: 0, untracked: 0, total: 0, },
      clean: false,
      ahead: null,
      behind: null,
      rebaseInProgress: false,
      error: "status unavailable",
    },);
  });

  test("unreadable ahead/behind counts degrade to nulls", async () => {
    dir = mkdtempSync(join(tmpdir(), "wtgit-",),);
    const git = fakeGit({
      "status --porcelain=v1 --untracked-files=normal": { code: 0, stdout: "", stderr: "", },
      "rev-list --left-right --count main...HEAD": { code: 1, stdout: "", stderr: "", },
      "rev-parse --git-dir": { code: 1, stdout: "", stderr: "", },
    },);

    const facts = await collectWorktreeGit({ cwd: dir, base: "main", canonicalRepoRoot: dir, git, },);
    expect(facts.dirty.total,).toBe(0,);
    expect(facts.clean,).toBe(true,);
    expect(facts.ahead,).toBeNull();
    expect(facts.behind,).toBeNull();
    expect(facts.rebaseInProgress,).toBe(false,);
  });

  test("git dir escaping the repository root is reported as an error", async () => {
    dir = mkdtempSync(join(tmpdir(), "wtgit-",),);
    const outside = mkdtempSync(join(tmpdir(), "wtgit-out-",),);
    try {
      const git = fakeGit({
        "status --porcelain=v1 --untracked-files=normal": { code: 0, stdout: "", stderr: "", },
        "rev-list --left-right --count main...HEAD": { code: 0, stdout: "0\t0\n", stderr: "", },
        "rev-parse --git-dir": gitDirResult(join(outside, ".git",),),
      },);

      const facts = await collectWorktreeGit({ cwd: dir, base: "main", canonicalRepoRoot: dir, git, },);
      expect(facts.error,).toBe("git directory escapes repository root",);
      expect(facts.rebaseInProgress,).toBe(false,);
    } finally {
      rmSync(outside, { recursive: true, force: true, },);
    }
  });
});
