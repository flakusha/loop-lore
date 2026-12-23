// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * project-service.ts — scoped project summary (P1, A§1.2/§1.5 read side).
 *
 * The registry tables are a CACHE: `git worktree list --porcelain` probed
 * live at sync time is the truth and upserts/prunes the rows. Every summary
 * is tier-labelled: `live` summaries were probed this request, `cached`
 * summaries read registry rows with their stored `probedAt` stamp.
 * Probes are argv-only git, never fetch, bounded by timeout + stdout cap.
 */
import type { Kysely, } from "kysely";
import { execFileSync, } from "node:child_process";
import { createHash, } from "node:crypto";
import { basename, dirname, relative, resolve, sep, } from "node:path";
import type { DB, } from "../db/schema";
import { scrubEnv, } from "../integrations/harness/env-scrub";
import {
  parseWorktreePorcelain,
  type PorcelainWorktree,
  worktreeBasename,
} from "../integrations/harness/repo-access/worktree-roots";
import { parseIntOr, } from "../utils/parse-number";

const PROBE_TIMEOUT_MS = 5_000;
const PROBE_MAX_BUFFER = 256 * 1024;
const SHA_SHORT_LEN = 12;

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
  freshness: "live" | "cached";
  probedAt: string | null;
}

/** A project with its worktrees and a computed roll-up. */
export interface ProjectSummary {
  id: string;
  displayName: string;
  root: string;
  commonDir: string;
  freshness: "live" | "cached";
  probedAt: string | null;
  rollup: { worktrees: number; dirty: number; unpushedCommits: number; locked: number };
  worktrees: ProjectWorktreeSummary[];
}

/** Run one bounded, network-free git probe; throws on any failure. */
function probeGit(args: string[], cwd: string,): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: PROBE_TIMEOUT_MS,
    maxBuffer: PROBE_MAX_BUFFER,
    stdio: ["ignore", "pipe", "ignore",],
    env: { ...scrubEnv(), GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", },
  },).trim();
}

/** Deterministic cache id for a common dir (per-machine path hash). */
function projectIdFor(commonDir: string,): string {
  return `prj_${createHash("sha256",).update(commonDir,).digest("hex",).slice(0, 16,)}`;
}

/** Dirty state + capped file count for one worktree; unknown on probe failure. */
function probeDirty(absPath: string,): { dirtyState: ProjectWorktreeSummary["dirtyState"]; dirtyFiles: number | null } {
  try {
    const out = probeGit(["status", "--porcelain", "--untracked-files=normal",], absPath,);
    if (out === "") { return { dirtyState: "clean", dirtyFiles: 0, }; }
    return { dirtyState: "dirty", dirtyFiles: out.split("\n",).length, };
  } catch {
    return { dirtyState: "unknown", dirtyFiles: null, };
  }
}

/** Ahead/behind vs upstream where one exists; both null otherwise. */
function probeAheadBehind(absPath: string,): { ahead: number | null; behind: number | null } {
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

/** Roll-up computed at read time, never stored (A§1.4). */
function rollupOf(worktrees: ProjectWorktreeSummary[],): ProjectSummary["rollup"] {
  return {
    worktrees: worktrees.length,
    dirty: worktrees.filter((w,) => w.dirtyState === "dirty").length,
    unpushedCommits: worktrees.reduce((sum, w,) => sum + (w.ahead ?? 0), 0,),
    locked: worktrees.filter((w,) => w.locked).length,
  };
}

/**
 * LIVE-probe the project containing `repoRoot` (any of its worktrees).
 * @param repoRoot - any worktree path of the project
 * @param ownerLaneFor - optional ledger lookup: ref -> lane label or null
 * @returns the live summary (also the shape written to the cache)
 * @throws when git cannot list worktrees at `repoRoot`
 */
export function probeProject(
  repoRoot: string,
  ownerLaneFor?: (ref: string,) => string | null,
): ProjectSummary {
  const entries = parseWorktreePorcelain(probeGit(["worktree", "list", "--porcelain",], repoRoot,),);
  const master = entries.find((e,) => e.isMaster) ?? entries[0];
  if (master === undefined) { throw new Error(`no worktrees listed at "${repoRoot}"`,); }
  const commonRaw = probeGit(["rev-parse", "--git-common-dir",], master.path,);
  const commonDir = resolve(master.path, commonRaw,);
  const projectRoot = dirname(master.path,);
  const probedAt = new Date().toISOString();
  const worktrees: ProjectWorktreeSummary[] = entries.map((entry: PorcelainWorktree,) => {
    const rel = relative(projectRoot, entry.path,);
    const relPath = rel.startsWith("..",) ? entry.path : rel.split(sep,).join("/",);
    const ref = worktreeBasename(entry.path,);
    const dirty = probeDirty(entry.path,);
    const ab = entry.bare ? { ahead: null, behind: null, } : probeAheadBehind(entry.path,);
    return {
      ref,
      relPath,
      absPath: entry.path,
      branch: entry.branch,
      shaShort: entry.headSha === null ? null : entry.headSha.slice(0, SHA_SHORT_LEN,),
      isMaster: entry.isMaster,
      locked: entry.locked,
      dirtyState: dirty.dirtyState,
      dirtyFiles: dirty.dirtyFiles,
      ahead: ab.ahead,
      behind: ab.behind,
      ownerLane: ownerLaneFor?.(ref,) ?? null,
      freshness: "live",
      probedAt,
    };
  },);

  return {
    id: projectIdFor(commonDir,),
    displayName: basename(master.path,),
    root: projectRoot,
    commonDir,
    freshness: "live",
    probedAt,
    rollup: rollupOf(worktrees,),
    worktrees,
  };
}

/** Upsert the probed project + worktrees into the registry cache (idempotent). */
async function upsertCache(database: Kysely<DB>, summary: ProjectSummary,): Promise<void> {
  const now = summary.probedAt ?? new Date().toISOString();
  await database
    .insertInto("projects",)
    .values({
      id: summary.id,
      root: summary.root,
      common_dir: summary.commonDir,
      display_name: summary.displayName,
      remote_hint: null,
      last_seen_at: now,
      probed_at: now,
    },)
    .onConflict((oc,) =>
      oc.column("id",).doUpdateSet({
        root: summary.root,
        common_dir: summary.commonDir,
        display_name: summary.displayName,
        last_seen_at: now,
        probed_at: now,
      },)
    )
    .execute();

  for (const wt of summary.worktrees) {
    const base = {
      abs_path: wt.absPath,
      branch: wt.branch,
      head: wt.shaShort,
      is_master: wt.isMaster ? 1 : 0,
      locked: wt.locked ? 1 : 0,
      owner_lane: wt.ownerLane,
      dirty_state: wt.dirtyState,
      ahead: wt.ahead,
      behind: wt.behind,
      probed_at: wt.probedAt,
      probe_ok: wt.dirtyState === "unknown" ? 0 : 1,
    };

    await database
      .insertInto("project_worktrees",)
      .values({
        id: `${summary.id}:${wt.relPath}`,
        project_id: summary.id,
        rel_path: wt.relPath,
        ...base,
      },)
      .onConflict((oc,) => oc.columns(["project_id", "rel_path",],).doUpdateSet(base,))
      .execute();
  }

  // Porcelain is truth: rows for worktrees no longer listed are pruned.
  const liveRels = summary.worktrees.map((w,) => w.relPath);
  await database
    .deleteFrom("project_worktrees",)
    .where("project_id", "=", summary.id,)
    .where("rel_path", "not in", liveRels,)
    .execute();
}

/**
 * LIVE-probe `repoRoot`'s project, refresh the cache, return the summary.
 * @param database - registry cache handle
 * @param repoRoot - any worktree path of the project
 * @param ownerLaneFor - optional ledger lookup: ref -> lane label or null
 * @returns the live summary
 */
export async function syncProject(
  database: Kysely<DB>,
  repoRoot: string,
  ownerLaneFor?: (ref: string,) => string | null,
): Promise<ProjectSummary> {
  const summary = probeProject(repoRoot, ownerLaneFor,);
  await upsertCache(database, summary,);
  return summary;
}

/**
 * CACHE-tier summaries for every registered project (no probing).
 * @param database - registry cache handle
 * @returns summaries labelled `cached` with their stored probe stamps
 */
export async function listCachedProjects(database: Kysely<DB>,): Promise<ProjectSummary[]> {
  const projects = await database.selectFrom("projects",).selectAll().execute();
  const out: ProjectSummary[] = [];
  for (const project of projects) {
    const rows = await database
      .selectFrom("project_worktrees",)
      .selectAll()
      .where("project_id", "=", project.id,)
      .execute();

    const worktrees: ProjectWorktreeSummary[] = rows.map((row,) => ({
      ref: basename(row.abs_path,),
      relPath: row.rel_path,
      absPath: row.abs_path,
      branch: row.branch,
      shaShort: row.head,
      isMaster: row.is_master === 1,
      locked: row.locked === 1,
      dirtyState: row.dirty_state === "dirty" || row.dirty_state === "clean" ? row.dirty_state : "unknown",
      dirtyFiles: null,
      ahead: row.ahead,
      behind: row.behind,
      ownerLane: row.owner_lane,
      freshness: "cached",
      probedAt: row.probed_at,
    }));

    out.push({
      id: project.id,
      displayName: project.display_name,
      root: project.root,
      commonDir: project.common_dir,
      freshness: "cached",
      probedAt: project.probed_at,
      rollup: rollupOf(worktrees,),
      worktrees,
    },);
  }

  return out;
}

/**
 * LIVE summary for one registered project, re-probed from any of its cached
 * worktree paths; refreshes the cache. Null when the id is unknown.
 * @param database - registry cache handle
 * @param projectId - registry project id
 * @param ownerLaneFor - optional ledger lookup: ref -> lane label or null
 * @returns the live summary, or null for an unknown project
 */
export async function syncProjectById(
  database: Kysely<DB>,
  projectId: string,
  ownerLaneFor?: (ref: string,) => string | null,
): Promise<ProjectSummary | null> {
  const row = await database
    .selectFrom("project_worktrees",)
    .select(["abs_path",],)
    .where("project_id", "=", projectId,)
    .orderBy("is_master", "desc",)
    .limit(1,)
    .executeTakeFirst();

  if (row === undefined) { return null; }
  try {
    return await syncProject(database, row.abs_path, ownerLaneFor,);
  } catch {
    return null;
  }
}
