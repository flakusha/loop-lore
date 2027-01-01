// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Live project probe + registry-cache upsert + in-memory probe cache
 * (moved from project-service.ts). The registry tables are a CACHE:
 * `git worktree list --porcelain` probed live at sync time is the truth
 * and upserts/prunes the rows.
 */
import { type Kysely, } from "kysely";
import { basename, dirname, relative, resolve, sep, } from "node:path";
import type { DB, } from "../db/schema";
import {
  parseWorktreePorcelain,
  type PorcelainWorktree,
  worktreeBasename,
} from "../integrations/harness/repo-access/worktree-roots";
import {
  probeAheadBehind,
  probeDiffShortstat,
  probeDirty,
  probeGit,
  probeRecentCommits,
  probeRemotes,
  type ProjectSummary,
  type ProjectWorktreeSummary,
  rollupOf,
  SHA_SHORT_LEN,
} from "./project-git-facts";
import { resolveProjectId, } from "./project-identity";
import { sumWorktreeDiskBytes, type WorktreeDiskOptions, } from "./worktree-disk";

const PROBE_CACHE_TTL_MS = 5_000;
const PROBE_CACHE_MAX = 32;
// ponytail: alias-keyed in-memory cache with oldest-entry eviction at the
// cap; per-project single-flight only if duplicate probes measurably hurt.
const probeCache = new Map<string, { summary: ProjectSummary; expiresAt: number }>();
const probeCacheAliases = new Map<string, string>();

/** Drop every in-memory probe-cache entry (tests ageing entries). */
export function clearProjectProbeCache(): void {
  probeCache.clear();
  probeCacheAliases.clear();
}

/** Re-apply the caller lane resolver to a cached summary worktrees. */
function withOwnerLanes(
  summary: ProjectSummary,
  ownerLaneFor?: (ref: string,) => string | null,
): ProjectSummary {
  return {
    ...summary,
    worktrees: summary.worktrees.map((w,) => ({
      ...w,
      ownerLane: (w.branch !== null ? ownerLaneFor?.(w.branch,) : undefined) ?? ownerLaneFor?.(w.ref,) ?? null,
    })),
  };
}

/** Drop every alias pointing at `key` (its probe-cache entry is gone or being replaced). */
function deleteProbeAliases(key: string,): void {
  for (const [alias, mapped,] of probeCacheAliases) {
    if (mapped === key) { probeCacheAliases.delete(alias,); }
  }
}

/** Cached live summary for `repoRoot` within the TTL, lanes re-applied. */
export function cachedProbe(
  repoRoot: string,
  ownerLaneFor?: (ref: string,) => string | null,
): ProjectSummary | null {
  const key = probeCacheAliases.get(resolve(repoRoot,),);
  if (key === undefined) { return null; }
  const entry = probeCache.get(key,);
  if (entry === undefined) { return null; }
  if (entry.expiresAt <= Date.now()) {
    probeCache.delete(key,);
    deleteProbeAliases(key,);
    return null;
  }

  return withOwnerLanes(entry.summary, ownerLaneFor,);
}

/** Remember a fresh probe under every alias a caller may present. */
export function rememberProbe(summary: ProjectSummary, repoRoot: string,): void {
  const commonDir = summary.commonDir!; // invariant: only unstripped probes are remembered
  if (!probeCache.has(commonDir,) && probeCache.size >= PROBE_CACHE_MAX) {
    const oldest = probeCache.keys().next().value;
    if (oldest !== undefined) {
      probeCache.delete(oldest,);
      deleteProbeAliases(oldest,);
    }
  }

  deleteProbeAliases(commonDir,);
  probeCache.set(commonDir, { summary, expiresAt: Date.now() + PROBE_CACHE_TTL_MS, },);
  const aliases = [
    resolve(repoRoot,),
    commonDir,
    summary.id,
    summary.identityKey,
    summary.root,
    ...summary.worktrees.map((w,) => w.absPath),
  ];

  for (const alias of aliases) { probeCacheAliases.set(alias, commonDir,); }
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
  diskOpts?: WorktreeDiskOptions,
): ProjectSummary {
  const entries = parseWorktreePorcelain(probeGit(["worktree", "list", "--porcelain",], repoRoot,),);
  const master = entries.find((e,) => e.isMaster) ?? entries[0];
  if (master === undefined) { throw new Error(`no worktrees listed at "${repoRoot}"`,); }
  const commonRaw = probeGit(["rev-parse", "--git-common-dir",], master.path,);
  const commonDir = resolve(master.path, commonRaw,);
  const projectRoot = dirname(master.path,);
  const probedAt = new Date().toISOString();
  const resolved = resolveProjectId(commonDir, master.path,);
  const worktrees: ProjectWorktreeSummary[] = entries.map((entry: PorcelainWorktree,) => {
    const rel = relative(projectRoot, entry.path,);
    const outsideProject = rel === ".." || rel.startsWith(`..${sep}`,);
    const relPath = outsideProject ? entry.path : rel.split(sep,).join("/",);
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
      ownerLane: (entry.branch !== null ? ownerLaneFor?.(entry.branch,) : undefined) ?? ownerLaneFor?.(ref,) ?? null,
      recentCommits: entry.bare ? [] : probeRecentCommits(entry.path,),
      diffShortstat: entry.bare ? null : probeDiffShortstat(entry.path,),
      diskBytes: entry.bare ? null : sumWorktreeDiskBytes(entry.path, diskOpts,),
      freshness: "live" as const,
      probedAt,
    };
  },);

  return {
    id: resolved.id,
    identityKey: resolved.identityKey,
    displayName: basename(master.path,),
    root: projectRoot,
    commonDir,
    freshness: "live",
    probedAt,
    rollup: rollupOf(worktrees,),
    worktrees,
    remotes: probeRemotes(master.path,),
  };
}

/** Upsert the probed project + worktrees into the registry cache (idempotent). */
export async function upsertCache(database: Kysely<DB>, summary: ProjectSummary,): Promise<void> {
  const now = summary.probedAt ?? new Date().toISOString();
  const commonDir = summary.commonDir!; // invariant: only unstripped probes reach cache writes
  // One-time rekey: rows written under the old hash id (or a stale UUID)
  // for this same common dir are replaced, never duplicated. The live
  // probe below re-inserts fresh worktree rows under the canonical id.
  const stale = await database
    .selectFrom("projects",)
    .select(["id",],)
    .where("common_dir", "=", commonDir,)
    .where("id", "!=", summary.id,)
    .execute();

  for (const row of stale) {
    await database.deleteFrom("project_worktrees",).where("project_id", "=", row.id,).execute();
    await database.deleteFrom("projects",).where("id", "=", row.id,).execute();
  }

  await database
    .insertInto("projects",)
    .values({
      id: summary.id,
      root: summary.root,
      common_dir: commonDir,
      display_name: summary.displayName,
      remote_hint: summary.remotes[0]?.fetchUrl ?? summary.remotes[0]?.pushUrl ?? null,
      last_seen_at: now,
      probed_at: now,
    },)
    .onConflict((oc,) =>
      oc.column("id",).doUpdateSet({
        root: summary.root,
        common_dir: commonDir,
        display_name: summary.displayName,
        remote_hint: summary.remotes[0]?.fetchUrl ?? summary.remotes[0]?.pushUrl ?? null,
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
