// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Advisory-only git-annex awareness for agent worktree spawn.
 *
 * Detection is filesystem-only: the repo git dir (a plain checkout has a
 * `.git` DIRECTORY, a linked worktree a `.git` FILE holding `gitdir: <path>`)
 * is resolved, then the shared `annex` store is looked for. A repo without
 * annex never pays a process spawn.
 *
 * When the store IS present the read-only probe `git annex find --not --in
 * here` lists the annexed files whose content is NOT available locally — the
 * dead symlinks an agent would otherwise discover mid-task. The command runs
 * through the spawn seam's own runner (no second spawn path), and every
 * failure degrades to a short note: the advisory NEVER fails a spawn.
 */
import fs from "node:fs";
import { join, resolve, } from "node:path";
import { redactRemoteUrl, } from "./remote-redact";

/** Sample paths reported alongside the count. */
export const ANNEX_SAMPLE_LIMIT = 5;

/** Annex findings for a spawn. Advisory only — never a spawn failure. */
export interface AnnexAdvisory {
  /** Annexed files whose content is NOT available locally. */
  dropped: number;
  /** Up to {@link ANNEX_SAMPLE_LIMIT} sample paths of those files. */
  sample: string[];
  /** Why the probe degraded (git-annex missing, command error). */
  note?: string;
}

/** The spawn seam's git runner — the probe never spawns a process itself. */
export interface AnnexGitRunner {
  (cwd: string, args: string[],): Promise<{ code: number; detail: string; stdout: string }>;
}

export interface AnnexProbeOptions {
  /** Repo root to probe (the worktree being spawned). */
  repoRoot: string;
  /** The spawn seam's runner — the probe adds no spawn path of its own. */
  runGit: AnnexGitRunner;
}

/**
 * Git dir of `repoRoot` without spawning: the `.git` directory of a plain
 * checkout, or the gitdir pointer inside a linked worktree's `.git` file.
 * @param repoRoot - repo (or worktree) root
 * @returns the git dir path, or null when it cannot be resolved.
 */
function gitDirOf(repoRoot: string,): string | null {
  const dotGit = join(repoRoot, ".git",);
  const stat = fs.statSync(dotGit, { throwIfNoEntry: false, },);
  if (stat?.isDirectory()) { return dotGit; }
  if (!stat?.isFile()) { return null; }

  try {
    const match = /gitdir:\s*(\S+)/.exec(fs.readFileSync(dotGit, "utf8",),);
    if (match?.[1] === undefined) { return null; }
    return resolve(repoRoot, match[1],);
  } catch {
    return null;
  }
}

/**
 * The git dir holding shared state — a linked worktree keeps the annex store
 * in the COMMON dir, not in its per-worktree git dir.
 * @param repoRoot - repo (or worktree) root
 * @returns the common git dir, or null when it cannot be resolved.
 */
function commonGitDirOf(repoRoot: string,): string | null {
  const gitDir = gitDirOf(repoRoot,);
  if (gitDir === null) { return null; }

  const commonFile = join(gitDir, "commondir",);
  if (!fs.existsSync(commonFile,)) { return gitDir; }

  try {
    return resolve(gitDir, fs.readFileSync(commonFile, "utf8",).trim(),);
  } catch {
    return gitDir;
  }
}

/**
 * Advisory for a spawn, or null when the repo has no annex store (no process
 * was spawned in that case).
 * @param options - repo root + the spawn seam's git runner
 * @returns the annex advisory, or null when there is no annex store.
 */
export async function probeAnnexAdvisory(
  { repoRoot, runGit, }: AnnexProbeOptions,
): Promise<AnnexAdvisory | null> {
  try {
    const commonDir = commonGitDirOf(repoRoot,);
    if (commonDir === null || !fs.existsSync(join(commonDir, "annex",),)) { return null; }

    const { code, detail, stdout, } = await runGit(repoRoot, [
      "annex",
      "find",
      "--not",
      "--in",
      "here",
    ],);

    if (code !== 0) {
      return {
        dropped: 0,
        sample: [],
        note: `git annex find failed (exit ${code})${detail === "" ? "" : `: ${redactRemoteUrl(detail,)}`}`,
      };
    }

    const files = stdout
      .split("\n",)
      .map((line,) => line.trim())
      .filter((line,) => line.length > 0);

    return { dropped: files.length, sample: files.slice(0, ANNEX_SAMPLE_LIMIT,), };
  } catch (error) {
    return {
      dropped: 0,
      sample: [],
      note: `annex probe failed: ${error instanceof Error ? error.message : String(error,)}`,
    };
  }
}
