// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only git collectors for the worktree status surface: worktree
 * enumeration + confinement, dirty counts, ahead/behind, rebase state.
 * Only read verbs run (`worktree list`, `status`, `rev-list`, `rev-parse`).
 */
import { existsSync, readFileSync, realpathSync, } from "node:fs";
import { basename, join, resolve, sep, } from "node:path";
import { scrubEnv, } from "../../integrations/harness/env-scrub";
import {
  isValidWorktreeRoot,
  parseWorktreePorcelain,
  readConfiguredTreeDir,
} from "../../integrations/harness/repo-access/worktree-roots";
import type { DirtyCounts, GitResult, ReadOnlyGit, } from "./worktree-status-types";

/** Plain branch/base ref (no options, no traversal). */
export const REF_RE = /^(?!-)[A-Za-z0-9._/-]+$/;

/** One enrolled porcelain worktree after canonicalisation + confinement. */
export interface EnrolledWorktree {
  name: string;
  path: string;
  branch: string | null;
  headSha: string | null;
  isMaster: boolean;
}

/** Facts read from git for one worktree checkout. */
export interface GitFacts {
  dirty: DirtyCounts;
  clean: boolean;
  ahead: number | null;
  behind: number | null;
  rebaseInProgress: boolean;
  error?: string;
}

/** Whether `candidate` equals or sits below canonical `root`. */
export function isPathInside(root: string, candidate: string,): boolean {
  return candidate === root || candidate.startsWith(`${root}${sep}`,);
}

/** `realpathSync` without throwing; `null` when unresolvable. */
export function canonicalReal(path: string,): string | null {
  try {
    return realpathSync(path,);
  } catch {
    return null;
  }
}

/** Spawn one TTY-free read-only command with a wall-clock cap. */
export async function runReadOnly(cmd: string[], cwd: string, timeoutMs = 5_000,): Promise<GitResult> {
  const child = Bun.spawn({
    cmd,
    cwd,
    env: scrubEnv(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  },);

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs,);

  try {
    const stdout = await new Response(child.stdout,).text();
    const stderr = await new Response(child.stderr,).text();
    const code = await child.exited;

    return { code: timedOut ? 124 : code, stdout, stderr, };
  } finally {
    clearTimeout(timer,);
  }
}

/** Default read-only git runner (`git <args>` in `cwd`). */
export async function runGitReadOnly(cwd: string, args: string[],): Promise<GitResult> {
  return runReadOnly(["git", ...args,], cwd,);
}

/** Porcelain worktrees restricted to the repo root + registered/tree roots. */
export async function listEnrolledWorktrees(
  canonicalRepoRoot: string,
  git: ReadOnlyGit,
  treeDir: string = readConfiguredTreeDir(canonicalRepoRoot,),
): Promise<{ worktrees: EnrolledWorktree[]; errors: string[] }> {
  const result = await git(canonicalRepoRoot, ["worktree", "list", "--porcelain",],);
  if (result.code !== 0) { throw new Error("worktree listing failed",); }
  const worktrees: EnrolledWorktree[] = [];
  const errors: string[] = [];
  for (const entry of parseWorktreePorcelain(result.stdout,)) {
    if (entry.path === "" || entry.path.includes("\0",)) {
      errors.push("skipped malformed worktree entry",);
      continue;
    }

    const raw = resolve(entry.path,);
    const canonical = canonicalReal(raw,);
    if (canonical === null) {
      errors.push("skipped unresolvable worktree",);
      continue;
    }

    if (canonical !== raw && !(entry.isMaster && canonical === canonicalRepoRoot)) {
      errors.push("skipped symlinked worktree path",);
      continue;
    }

    if (entry.isMaster) {
      if (canonical !== canonicalRepoRoot) {
        errors.push("skipped master worktree outside repository root",);
        continue;
      }

      worktrees.push({
        name: basename(canonical,),
        path: canonical,
        branch: entry.branch,
        headSha: entry.headSha,
        isMaster: true,
      },);

      continue;
    }

    if (!isValidWorktreeRoot({ canonicalRepoRoot, root: canonical, registered: true, treeDir, },)) {
      errors.push("skipped unconfined worktree path",);
      continue;
    }

    worktrees.push({
      name: basename(canonical,),
      path: canonical,
      branch: entry.branch,
      headSha: entry.headSha,
      isMaster: false,
    },);
  }

  return { worktrees, errors, };
}

/** Tally `status --porcelain=v1` lines into staged/unstaged/untracked. */
export function parsePorcelainStatus(stdout: string,): DirtyCounts {
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  for (const line of stdout.split("\n",)) {
    if (line.length < 2) { continue; }
    const x = line[0];
    const y = line[1];
    if (x === "!" || y === "!") { continue; }
    if (x === "?" && y === "?") {
      untracked++;
      continue;
    }

    if (x === " " && y === " ") { continue; }
    if (x !== " " && x !== "?") { staged++; }
    if (y !== " " && y !== "?") { unstaged++; }
  }

  return { staged, unstaged, untracked, total: staged + unstaged + untracked, };
}

/** Read dirty counts, ahead/behind, and rebase state for one checkout. */
export async function collectWorktreeGit(opts: {
  cwd: string;
  base: string;
  canonicalRepoRoot: string;
  git: ReadOnlyGit;
},): Promise<GitFacts> {
  const empty = { staged: 0, unstaged: 0, untracked: 0, total: 0, };
  const status = await opts.git(opts.cwd, ["status", "--porcelain=v1", "--untracked-files=normal",],);
  const counts = await opts.git(opts.cwd, ["rev-list", "--left-right", "--count", `${opts.base}...HEAD`,],);
  const gitDir = await opts.git(opts.cwd, ["rev-parse", "--git-dir",],);

  if (status.code !== 0) {
    return {
      dirty: empty,
      clean: false,
      ahead: null,
      behind: null,
      rebaseInProgress: false,
      error: "status unavailable",
    };
  }

  const dirty = parsePorcelainStatus(status.stdout,);
  let ahead: number | null = null;
  let behind: number | null = null;
  if (counts.code === 0) {
    const match = /^(\d+)\s+(\d+)\s*$/m.exec(counts.stdout.trim(),);
    if (match) {
      behind = Number(match[1],);
      ahead = Number(match[2],);
    }
  }

  let rebaseInProgress = false;
  let error: string | undefined;
  if (gitDir.code === 0) {
    const rawDir = gitDir.stdout.trim();
    if (rawDir !== "") {
      const canonical = canonicalReal(resolve(opts.cwd, rawDir,),);
      if (canonical === null || !isPathInside(opts.canonicalRepoRoot, canonical,)) {
        error = "git directory escapes repository root";
      } else {
        rebaseInProgress = existsSync(join(canonical, "rebase-merge",),) ||
          existsSync(join(canonical, "rebase-apply",),);
      }
    }
  }

  return {
    dirty,
    clean: dirty.total === 0,
    ahead,
    behind,
    rebaseInProgress,
    ...(error === undefined ? {} : { error, }),
  };
}

/** Read `[branches] root` from giwt.toml, defaulting to `dev`. */
export function readConfiguredBase(repoRoot: string,): string {
  try {
    const text = readFileSync(join(repoRoot, "giwt.toml",), "utf8",);
    let inBranches = false;
    for (const raw of text.split("\n",)) {
      const line = raw.trim();
      if (line.startsWith("[",)) {
        inBranches = line === "[branches]";
        continue;
      }

      if (!inBranches) { continue; }
      const match = /^root\s*=\s*"([^"]+)"/.exec(line,);
      if (match?.[1] && REF_RE.test(match[1],) && !match[1].includes("..",)) { return match[1]; }
      if (match) { break; }
    }
  } catch {
    // absent giwt.toml: default base
  }

  return "dev";
}
