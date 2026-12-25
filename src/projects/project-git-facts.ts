// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounded git-fact probes behind the scoped project summary (moved from
 * project-service.ts): argv-only git, never fetch, capped output.
 */
import { execFileSync, } from "node:child_process";
import { redactRemoteUrl, } from "../agent/api/remote-redact";
import { scrubEnv, } from "../integrations/harness/env-scrub";
import { parseExpiryMs, } from "../utils/date";
import { parseIntOr, } from "../utils/parse-number";

const PROBE_TIMEOUT_MS = 5_000;
const PROBE_MAX_BUFFER = 256 * 1024;
export const SHA_SHORT_LEN = 12;
const REMOTE_MAX_COUNT = 16;
const REMOTE_URL_MAX_LEN = 512;
const REMOTE_URL_TRUNCATION_MARKER = "…[truncated]";

/** Summary tier: probed this request, served from cache, or stale cache. */
export type ProjectFreshness = "live" | "cached" | "cache-stale";

/** One bounded git fact: a recent commit (subject capped, never fetched). */
export interface ProjectCommitFact {
  sha: string;
  subject: string;
  date: string;
}

/** One worktree in a project summary; `shaShort` is the short HEAD sha. */
export interface ProjectWorktreeSummary {
  ref: string;
  relPath: string;
  absPath: string;
  branch: string | null;
  shaShort: string | null;
  isMaster: boolean;
  locked: boolean;
  dirtyState: "clean" | "dirty" | "unknown";
  dirtyFiles: number | null;
  ahead: number | null;
  behind: number | null;
  ownerLane: string | null;
  recentCommits: ProjectCommitFact[];
  diffShortstat: string | null;
  /** Probe-only bounded disk sum (live tier); null cached/unknown/bare. */
  diskBytes: number | null;
  freshness: ProjectFreshness;
  probedAt: string | null;
}

/** One git remote (project-level, common-dir config); URLs credential-redacted. */
export interface ProjectRemoteFact {
  name: string;
  fetchUrl: string | null;
  pushUrl: string | null;
}

/** A project with its worktrees and a computed roll-up. */
export interface ProjectSummary {
  id: string;
  identityKey: string;
  displayName: string;
  root: string;
  commonDir: string | null;
  freshness: ProjectFreshness;
  probedAt: string | null;
  rollup: { worktrees: number; dirty: number; unpushedCommits: number; locked: number; lastActivityAt: string | null };
  worktrees: ProjectWorktreeSummary[];
  remotes: ProjectRemoteFact[];
}

/** Run one bounded, network-free git probe; throws on any failure. */
export function probeGit(args: string[], cwd: string,): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: PROBE_TIMEOUT_MS,
    maxBuffer: PROBE_MAX_BUFFER,
    stdio: ["ignore", "pipe", "ignore",],
    env: { ...scrubEnv(), GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", },
  },).trim();
}

/** Last 5 commits, argv-only and buffer-capped; empty on any failure. */
export function probeRecentCommits(absPath: string,): ProjectCommitFact[] {
  try {
    const out = probeGit(["log", "-5", "--format=%h%x09%s%x09%ad", "--date=short",], absPath,);
    if (out === "") { return []; }
    return out.split("\n",).slice(0, 5,).map((line,) => {
      const firstTab = line.indexOf("\t",);
      const lastTab = line.lastIndexOf("\t",);
      if (firstTab === -1 || lastTab <= firstTab) { return { sha: line, subject: "", date: "", }; }
      return {
        sha: line.slice(0, firstTab,),
        subject: line.slice(firstTab + 1, lastTab,).slice(0, 200,),
        date: line.slice(lastTab + 1,),
      };
    },);
  } catch {
    return [];
  }
}

/** `git diff --shortstat HEAD` (staged+unstaged vs HEAD); null on failure. */
export function probeDiffShortstat(absPath: string,): string | null {
  try {
    const out = probeGit(["diff", "--shortstat", "HEAD",], absPath,);
    return out === "" ? null : out.slice(0, 200,);
  } catch {
    return null;
  }
}

/** Cap a (already redacted) remote URL: 512 chars plus a truncation marker. */
function capRemoteUrl(url: string,): string {
  const redacted = redactRemoteUrl(url,);
  return redacted.length > REMOTE_URL_MAX_LEN
    ? `${redacted.slice(0, REMOTE_URL_MAX_LEN,)}${REMOTE_URL_TRUNCATION_MARKER}`
    : redacted;
}

/**
 * `git remote -v` on the master worktree (remotes live in the common-dir
 * config, so this is a project-level fact). Every URL passes through
 * `redactRemoteUrl` before it can leave the probe. Capped at 16 remotes;
 * URLs truncated at 512 chars with `…[truncated]`. Empty on any failure.
 */
export function probeRemotes(absPath: string,): ProjectRemoteFact[] {
  try {
    const out = probeGit(["remote", "-v",], absPath,);
    if (out === "") { return []; }
    const byName = new Map<string, ProjectRemoteFact>();
    for (const line of out.split("\n",)) {
      const match = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(line.trim(),);
      if (match === null) { continue; }
      const nameRaw = match[1]!;
      const urlRaw = match[2]!;
      const kind = match[3]!;
      let remote = byName.get(nameRaw,);
      if (remote === undefined) {
        if (byName.size >= REMOTE_MAX_COUNT) { continue; }
        remote = { name: nameRaw.slice(0, 64,), fetchUrl: null, pushUrl: null, };
        byName.set(nameRaw, remote,);
      }

      const capped = capRemoteUrl(urlRaw,);
      if (kind === "push") { remote.pushUrl = capped; }
      else { remote.fetchUrl = capped; }
    }

    return [...byName.values(),];
  } catch {
    return [];
  }
}

/** Dirty state + capped file count for one worktree; unknown on probe failure. */
export function probeDirty(
  absPath: string,
): { dirtyState: ProjectWorktreeSummary["dirtyState"]; dirtyFiles: number | null } {
  try {
    const out = probeGit(["status", "--porcelain", "--untracked-files=normal",], absPath,);
    if (out === "") { return { dirtyState: "clean", dirtyFiles: 0, }; }
    return { dirtyState: "dirty", dirtyFiles: out.split("\n",).length, };
  } catch {
    return { dirtyState: "unknown", dirtyFiles: null, };
  }
}

/** Ahead/behind vs upstream where one exists; both null otherwise. */
export function probeAheadBehind(absPath: string,): { ahead: number | null; behind: number | null } {
  try {
    const out = probeGit(["rev-list", "--left-right", "--count", "@{upstream}...HEAD",], absPath,);
    const [behindRaw, aheadRaw,] = out.split(/\s+/,);
    const behind = parseIntOr(behindRaw ?? "", Number.NaN,);
    const ahead = parseIntOr(aheadRaw ?? "", Number.NaN,);
    return {
      ahead: Number.isFinite(ahead,) ? ahead : null,
      behind: Number.isFinite(behind,) ? behind : null,
    };
  } catch {
    return { ahead: null, behind: null, };
  }
}

/** Roll-up computed at read time, never stored (A§1.4). Disk stays
 * per-worktree (`diskBytes`, live probe only) — no rollup total, which
 * would need null-semantics for unknown/cached worktrees.
 * `lastActivityAt` reuses already-probed stamps only (no new probes). */
export function rollupOf(worktrees: ProjectWorktreeSummary[],): ProjectSummary["rollup"] {
  let lastActivityAt: string | null = null;
  let lastActivityMs: number | null = null;
  for (const w of worktrees) {
    for (const candidate of [w.probedAt, ...w.recentCommits.map((c,) => c.date),]) {
      const ms = parseExpiryMs(candidate,);
      if (ms !== null && (lastActivityMs === null || ms > lastActivityMs)) {
        lastActivityAt = candidate;
        lastActivityMs = ms;
      }
    }
  }

  return {
    worktrees: worktrees.length,
    dirty: worktrees.filter((w,) => w.dirtyState === "dirty").length,
    unpushedCommits: worktrees.reduce((sum, w,) => sum + (w.ahead ?? 0), 0,),
    locked: worktrees.filter((w,) => w.locked).length,
    lastActivityAt,
  };
}
