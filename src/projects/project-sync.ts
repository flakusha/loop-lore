// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Sync/cache-tier project summaries, principal scoping and the ledger
 * owner-lane resolver (moved from project-service.ts).
 */
import { type Kysely, } from "kysely";
import { closeSync, fstatSync, openSync, readSync, } from "node:fs";
import { basename, join, } from "node:path";
import type { DB, } from "../db/schema";
import { readConfiguredTreeDir, } from "../integrations/harness/repo-access/worktree-roots";
import { jsonParseOr, } from "../utils";
import {
  type ProjectFreshness,
  type ProjectSummary,
  type ProjectWorktreeSummary,
  rollupOf,
} from "./project-git-facts";
import { projectIdFor, } from "./project-identity";
import { cachedProbe, probeProject, rememberProbe, upsertCache, } from "./project-probe";
import type { WorktreeDiskOptions, } from "./worktree-disk";

/** Options for the async sync path (routes + assistant tools). */
export interface SyncProjectOptions {
  /** Bypass the 5 s in-memory probe cache and re-probe (`?probe=1`). */
  forceProbe?: boolean;
  /** Bounded disk-sum caps for the live probe (tests inject tiny caps). */
  disk?: WorktreeDiskOptions;
}

/**
 * LIVE-probe `repoRoot` project (5 s in-memory cache unless forced),
 * refresh the registry cache, return the summary. The raw synchronous
 * `probeProject` stays uncached.
 * @param database - registry cache handle
 * @param repoRoot - any worktree path of the project
 * @param ownerLaneFor - optional ledger lookup: ref -> lane label or null
 * @param opts - `forceProbe` bypasses the in-memory cache (`?probe=1`)
 * @returns the live summary
 */
export async function syncProject(
  database: Kysely<DB>,
  repoRoot: string,
  ownerLaneFor?: (ref: string,) => string | null,
  opts?: SyncProjectOptions,
): Promise<ProjectSummary> {
  if (opts?.forceProbe !== true) {
    const cached = cachedProbe(repoRoot, ownerLaneFor,);
    if (cached !== null) { return cached; }
  }

  const summary = probeProject(repoRoot, ownerLaneFor, opts?.disk,);
  rememberProbe(summary, repoRoot,);
  await upsertCache(database, summary,);
  return summary;
}

/** Structural project row as read from the registry cache. */
interface ProjectRowShape {
  id: string;
  display_name: string;
  root: string;
  common_dir: string;
  probed_at: string | null;
}

/** Structural worktree row as read from the registry cache. */
interface WorktreeRowShape {
  abs_path: string;
  branch: string | null;
  head: string | null;
  is_master: number;
  locked: number;
  dirty_state: string;
  ahead: number | null;
  behind: number | null;
  owner_lane: string | null;
  rel_path: string;
  probed_at: string | null;
}

/** Principal scope for scoped reads (D-3): a project is visible when one of
 * its worktrees matches a granted ref (bare worktree name) or an owned
 * absolute path. `undefined` scope means unrestricted (admin/internal-service). */
export interface ProjectScope {
  readonly worktreeRefs: ReadonlySet<string>;
  readonly worktreeAbsPaths: ReadonlySet<string>;
  /** External-agent scopes only: null `commonDir` on filtered copies. */
  readonly stripCommonDir?: boolean;
}

/** Whether any worktree matches the scope; undefined scope admits all. */
export function projectInScope(
  scope: ProjectScope | undefined,
  worktrees: readonly { ref: string; absPath: string }[],
): boolean {
  if (scope === undefined) { return true; }
  return worktrees.some((w,) => scope.worktreeRefs.has(w.ref,) || scope.worktreeAbsPaths.has(w.absPath,));
}

/**
 * Worktree-granular copy for a scoped principal: only scope-matching
 * worktrees survive; rollup recomputed over the visible subset.
 * Undefined scope returns input unchanged; input never mutated. A
 * `stripCommonDir` scope (external-agent only) also nulls `commonDir`
 * on the copy — the cached/probed summary keeps the real value.
 */
export function filterSummaryToScope(
  summary: ProjectSummary,
  scope: ProjectScope | undefined,
): ProjectSummary {
  if (scope === undefined) { return summary; }
  const worktrees = summary.worktrees.filter((w,) =>
    scope.worktreeRefs.has(w.ref,) || scope.worktreeAbsPaths.has(w.absPath,)
  );

  const base = scope.stripCommonDir === true ? { ...summary, commonDir: null, } : summary;
  return { ...base, worktrees, rollup: rollupOf(worktrees,), };
}

/** Build a non-live summary from cache rows (facts are probe-only: empty). */
function summaryFromRows(
  project: ProjectRowShape,
  rows: WorktreeRowShape[],
  freshness: ProjectFreshness,
): ProjectSummary {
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
    recentCommits: [],
    diffShortstat: null,
    diskBytes: null,
    freshness,
    probedAt: row.probed_at,
  }));

  return {
    id: project.id,
    identityKey: projectIdFor(project.common_dir,),
    displayName: project.display_name,
    root: project.root,
    commonDir: project.common_dir,
    freshness,
    probedAt: project.probed_at,
    rollup: rollupOf(worktrees,),
    worktrees,
    remotes: [],
  };
}

/**
 * CACHE-tier summaries for every registered project (no probing).
 * @param database - registry cache handle
 * @returns summaries labelled `cached` with their stored probe stamps
 */
export async function listCachedProjects(
  database: Kysely<DB>,
  scope?: ProjectScope,
): Promise<ProjectSummary[]> {
  const projects = await database.selectFrom("projects",).selectAll().execute();
  const out: ProjectSummary[] = [];
  for (const project of projects) {
    const rows = await database
      .selectFrom("project_worktrees",)
      .selectAll()
      .where("project_id", "=", project.id,)
      .execute();

    const summary = filterSummaryToScope(summaryFromRows(project, rows, "cached",), scope,);
    if (projectInScope(scope, summary.worktrees,)) { out.push(summary,); }
  }

  return out;
}

/**
 * LIVE summary for one registered project, re-probed from any of its cached
 * worktree paths; refreshes the cache. Accepts the stored projectId or the
 * hash identityKey. On probe failure the cached rows are served labelled
 * `cache-stale`; null only when nothing is cached for the id.
 * @param database - registry cache handle
 * @param projectId - registry project id or identityKey
 * @param ownerLaneFor - optional ledger lookup: ref -> lane label or null
 * @returns the live (or cache-stale) summary, or null for an unknown project
 */
export async function syncProjectById(
  database: Kysely<DB>,
  projectId: string,
  ownerLaneFor?: (ref: string,) => string | null,
  opts?: SyncProjectOptions,
  scope?: ProjectScope,
): Promise<ProjectSummary | null> {
  let project = await database
    .selectFrom("projects",)
    .selectAll()
    .where("id", "=", projectId,)
    .executeTakeFirst();

  if (project === undefined) {
    const all = await database.selectFrom("projects",).selectAll().execute();
    project = all.find((p,) => projectIdFor(p.common_dir,) === projectId);
  }

  if (project === undefined) { return null; }

  const rows = await database
    .selectFrom("project_worktrees",)
    .selectAll()
    .where("project_id", "=", project.id,)
    .orderBy("is_master", "desc",)
    .execute();

  // Scoped-out projects read as missing (404), checked against cached rows
  // before any live probe runs.
  if (!projectInScope(scope, rows.map((row,) => ({ ref: basename(row.abs_path,), absPath: row.abs_path, })),)) {
    return null;
  }

  for (const row of rows) {
    try {
      const live = filterSummaryToScope(await syncProject(database, row.abs_path, ownerLaneFor, opts,), scope,);
      // Scoped live probe with zero visible worktrees reads as missing.
      if (!projectInScope(scope, live.worktrees,)) { return null; }
      return live;
    } catch {
      // Try the next cached worktree path before falling back to stale.
    }
  }

  return filterSummaryToScope(summaryFromRows(project, rows, "cache-stale",), scope,);
}

const LEDGER_TAIL_BYTES = 256 * 1024;

/** Parse ledger tail lines into branch -> lane (latest entry wins). */
function parseLedgerTail(text: string, partialFirst: boolean, lanes: Map<string, string>,): void {
  const lines = text.split("\n",);
  if (partialFirst) { lines.shift(); }
  for (const line of lines) {
    if (line.trim() === "") { continue; }
    const entry = jsonParseOr(line, null,);
    if (entry === null || typeof entry !== "object") { continue; }
    const record = entry as Record<string, unknown>;
    const branch = record.branch;
    const lane = record.lane ?? record.owner_lane ?? record.owner;
    if (typeof branch === "string" && typeof lane === "string" && lane !== "") {
      lanes.set(branch, lane,);
    }
  }
}

/**
 * Bounded-tail owner-lane resolver over `<repoRoot>/<treeDir>/.ledger.jsonl`.
 * Reads only the last 256 KiB, keys entries by their `branch` field, and
 * honors a `lane`/`owner_lane`/`owner` string when present (latest wins).
 * The real giwt ledger keys by branch but carries no lane/owner field
 * (agent/cmd/msg only), so this resolves null there — no semantics are
 * invented from agent pids. Missing/unreadable ledger → always null.
 * @param repoRoot - project root holding the configured tree dir
 * @returns ref/branch -> lane label resolver; never throws
 */
export function ledgerOwnerLaneFor(repoRoot: string,): (ref: string,) => string | null {
  const lanes = new Map<string, string>();
  try {
    const ledgerPath = join(repoRoot, readConfiguredTreeDir(repoRoot,), ".ledger.jsonl",);
    const fd = openSync(ledgerPath, "r",);
    try {
      const size = fstatSync(fd,).size;
      const start = Math.max(0, size - LEDGER_TAIL_BYTES,);
      const length = size - start;
      const buffer = Buffer.alloc(length,);
      readSync(fd, buffer, 0, length, start,);
      parseLedgerTail(buffer.toString("utf8",), start > 0, lanes,);
    } finally {
      closeSync(fd,);
    }
  } catch {
    return () => null;
  }

  return (ref: string,): string | null => lanes.get(ref,) ?? null;
}
