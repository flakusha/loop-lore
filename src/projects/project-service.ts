// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 1245

/**
 * project-service.ts — scoped project summary (P1, A§1.2/§1.5 read side).
 *
 * The registry tables are a CACHE: `git worktree list --porcelain` probed
 * live at sync time is the truth and upserts/prunes the rows. Every summary
 * is tier-labelled: `live` summaries were probed this request, `cached`
 * summaries read registry rows with their stored `probedAt` stamp.
 * Probes are argv-only git, never fetch, bounded by timeout + stdout cap.
 */
import { type ExpressionBuilder, type Kysely, } from "kysely";
import { execFileSync, } from "node:child_process";
import { createHash, randomUUID, } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, writeFileSync, } from "node:fs";
import { basename, dirname, join, relative, resolve, sep, } from "node:path";
import { redactRemoteUrl, } from "../agent/api/remote-redact";
import type { DB, } from "../db/schema";
import { scrubEnv, } from "../integrations/harness/env-scrub";
import {
  parseWorktreePorcelain,
  type PorcelainWorktree,
  readConfiguredTreeDir,
  worktreeBasename,
} from "../integrations/harness/repo-access/worktree-roots";
import { getChildLogger, } from "../logger";
import { isRecord, jsonParseOr, safeJsonStringify, } from "../utils";
import { parseExpiryMs, toDate, } from "../utils/date";
import { parseIntOr, } from "../utils/parse-number";
import { sumWorktreeDiskBytes, type WorktreeDiskOptions, } from "./worktree-disk";

const PROBE_TIMEOUT_MS = 5_000;
const PROBE_MAX_BUFFER = 256 * 1024;
const SHA_SHORT_LEN = 12;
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

/** Deterministic identity key for a common dir (per-machine path hash). */
function projectIdFor(commonDir: string,): string {
  return `prj_${createHash("sha256",).update(commonDir,).digest("hex",).slice(0, 16,)}`;
}

/** Tracked project-identity file at the master repo root (D-4). */
export const PROJECT_ID_FILE = ".loop-lore-project";

const PROJECT_ID_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Fits one-line JSON v1 ({v,id,createdAt}) plus unknown-field headroom.
const PROJECT_ID_FILE_MAX_BYTES = 1024;
const PROJECT_ID_FILE_VERSION = 1;

/** Repo toplevel for `cwd`, or null (bare repo / not a checkout). */
function repoToplevel(cwd: string,): string | null {
  try {
    const toplevel = probeGit(["rev-parse", "--show-toplevel",], cwd,);
    return toplevel === "" ? null : toplevel;
  } catch {
    return null;
  }
}

/** Bounded read: legacy bare UUID or JSON v1 ({v:1,id}); other versions/garbage read as absent. */
function readTrackedProjectId(toplevel: string,): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(join(toplevel, PROJECT_ID_FILE,), "r",);
    if (fstatSync(fd,).size > PROJECT_ID_FILE_MAX_BYTES) { return null; }
    const buf = Buffer.alloc(PROJECT_ID_FILE_MAX_BYTES,);
    const read = readSync(fd, buf, 0, PROJECT_ID_FILE_MAX_BYTES, 0,);
    const text = buf.toString("utf8", 0, read,).trim();
    if (PROJECT_ID_UUID_RE.test(text,)) { return text; }
    const parsed: unknown = jsonParseOr<unknown>(text, null,);
    if (!isRecord(parsed,) || parsed.v !== PROJECT_ID_FILE_VERSION) { return null; }
    return typeof parsed.id === "string" && PROJECT_ID_UUID_RE.test(parsed.id,) ? parsed.id : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) { closeSync(fd,); }
  }
}

/** Best-effort tracked id write; false when the checkout is unwritable. */
function writeTrackedProjectId(toplevel: string, id: string,): boolean {
  try {
    const body = safeJsonStringify({ v: PROJECT_ID_FILE_VERSION, id, createdAt: new Date().toISOString(), },);
    if (!body.ok) { return false; }
    writeFileSync(join(toplevel, PROJECT_ID_FILE,), `${body.value}\n`, "utf8",);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stable project id (A§1.1, D-4): resolution order is tracked file
 * (`PROJECT_ID_FILE` at the master toplevel — travels with clone/fetch,
 * so machines agree) > git-config cache (`loop-lore.projectId` in the
 * common dir) > mint a UUID into BOTH > hash `identityKey` fallback.
 * Every store is best-effort and never fails the sync; a bare repo (no
 * toplevel) skips the tracked file and uses config/hash only. The hash
 * `identityKey` remains machine-local (common-dir path). Writes emit
 * JSON v1; legacy bare-UUID files still read as their id.
 */
function resolveProjectId(commonDir: string, cwd: string,): { id: string; identityKey: string } {
  const identityKey = projectIdFor(commonDir,);
  const configFile = join(commonDir, "config",);
  const toplevel = repoToplevel(cwd,);

  const tracked = toplevel === null ? null : readTrackedProjectId(toplevel,);
  if (tracked !== null) {
    try {
      probeGit(["config", "--file", configFile, "loop-lore.projectId", tracked,], cwd,);
    } catch {
      // Cache refresh is best-effort; the tracked id already won.
    }

    return { id: tracked, identityKey, };
  }

  let stored: string | null = null;
  try {
    const value = probeGit(["config", "--file", configFile, "--get", "loop-lore.projectId",], cwd,).trim();
    if (value !== "" && value.length <= 128 && !/\s/.test(value,)) { stored = value; }
  } catch {
    // Absent/unreadable: fall through to minting.
  }

  if (stored !== null) {
    if (toplevel !== null && PROJECT_ID_UUID_RE.test(stored,)) {
      writeTrackedProjectId(toplevel, stored,);
    }

    return { id: stored, identityKey, };
  }

  const minted = randomUUID();
  let configStored = false;
  try {
    probeGit(["config", "--file", configFile, "loop-lore.projectId", minted,], cwd,);
    configStored = true;
  } catch {
    // Tracked write below may still carry the minted id.
  }

  const trackedStored = toplevel !== null && writeTrackedProjectId(toplevel, minted,);
  if (configStored || trackedStored) { return { id: minted, identityKey, }; }
  return { id: identityKey, identityKey, };
}

/** Last 5 commits, argv-only and buffer-capped; empty on any failure. */
function probeRecentCommits(absPath: string,): ProjectCommitFact[] {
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
function probeDiffShortstat(absPath: string,): string | null {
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
function probeRemotes(absPath: string,): ProjectRemoteFact[] {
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

/** Roll-up computed at read time, never stored (A§1.4). Disk stays
 * per-worktree (`diskBytes`, live probe only) — no rollup total, which
 * would need null-semantics for unknown/cached worktrees.
 * `lastActivityAt` reuses already-probed stamps only (no new probes). */
function rollupOf(worktrees: ProjectWorktreeSummary[],): ProjectSummary["rollup"] {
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
async function upsertCache(database: Kysely<DB>, summary: ProjectSummary,): Promise<void> {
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

/** Options for the async sync path (routes + assistant tools). */
export interface SyncProjectOptions {
  /** Bypass the 5 s in-memory probe cache and re-probe (`?probe=1`). */
  forceProbe?: boolean;
  /** Bounded disk-sum caps for the live probe (tests inject tiny caps). */
  disk?: WorktreeDiskOptions;
}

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

/** Cached live summary for `repoRoot` within the TTL, lanes re-applied. */
function cachedProbe(
  repoRoot: string,
  ownerLaneFor?: (ref: string,) => string | null,
): ProjectSummary | null {
  const key = probeCacheAliases.get(resolve(repoRoot,),);
  if (key === undefined) { return null; }
  const entry = probeCache.get(key,);
  if (entry === undefined) { return null; }
  if (entry.expiresAt <= Date.now()) {
    probeCache.delete(key,);
    return null;
  }

  return withOwnerLanes(entry.summary, ownerLaneFor,);
}

/** Remember a fresh probe under every alias a caller may present. */
function rememberProbe(summary: ProjectSummary, repoRoot: string,): void {
  const commonDir = summary.commonDir!; // invariant: only unstripped probes are remembered
  if (!probeCache.has(commonDir,) && probeCache.size >= PROBE_CACHE_MAX) {
    const oldest = probeCache.keys().next().value;
    if (oldest !== undefined) {
      probeCache.delete(oldest,);
      for (const [alias, key,] of probeCacheAliases) {
        if (key === oldest) { probeCacheAliases.delete(alias,); }
      }
    }
  }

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

// ── instance_projects enrolment (D-5) ─────────────────────────────────────

/** Heartbeat age past which an enrolment reads stale at list time. */
export const INSTANCE_PROJECT_STALE_MS = 300_000;

/**
 * Heartbeat age past which a credential-NULL enrolment is pruned as an
 * orphan at gossip poll end: 7 days, far past the 300 s stale window.
 * Orphan cleanup only -- revocation of live senders stays with the
 * gossip sweep, which cannot reach rows under a dead instanceId (they
 * never appear in a complete advertisement). Credential-bound rows
 * are never pruned.
 */
export const INSTANCE_PROJECT_PRUNE_AFTER_MS = 604_800_000;
export const INSTANCE_ID_MAX_LEN = 256;
export const INSTANCE_CAPS_MAX_COUNT = 32;
export const INSTANCE_CAPS_MAX_LEN = 128;

/** One instance enrolment row (D-5), caps decoded from stored JSON. */
export interface InstanceProject {
  instanceId: string;
  projectId: string;
  caps: string[];
  lastHeartbeatAt: string;
}

/** Enrolment row plus read-time staleness (age > INSTANCE_PROJECT_STALE_MS). */
export interface InstanceProjectListEntry extends InstanceProject {
  stale: boolean;
}

/**
 * Caller credential for enrolment lifecycle binding (D-5 hardening):
 * `credentialId` is the caller's server-resolved token row id (`null` for
 * JWT admin / internal-service, which carry no token credential);
 * `bypassCredentialBinding` is true for admin/internal-service callers,
 * which may enrol over, heartbeat and revoke any row and rebind it to
 * their (null) credential. Omitting the caller preserves the legacy
 * unbound behaviour (binds NULL, touches any row) for internal callers.
 */
export interface InstanceProjectCaller {
  credentialId: string | null;
  bypassCredentialBinding?: boolean;
}

/** Thrown by enrol when a non-bypass caller hits a row owned by another credential. */
export class InstanceProjectCredentialConflictError extends Error {}

/** Validation message for an instance id value, or null when valid. */
export function instanceIdError(value: unknown,): string | null {
  if (typeof value !== "string" || value.trim() === "") { return "instanceId must be a non-empty string"; }
  if (value.length > INSTANCE_ID_MAX_LEN) { return `instanceId exceeds ${INSTANCE_ID_MAX_LEN} characters`; }
  if (/[\u0000-\u001f\u007f]/.test(value,)) { return "instanceId must not contain control characters"; }
  return null;
}

/** Validation message for a caps value (undefined = none), or null when valid. */
export function instanceCapsError(value: unknown,): string | null {
  if (value === undefined) { return null; }
  if (!Array.isArray(value,)) { return "caps must be an array of strings"; }
  if (value.length > INSTANCE_CAPS_MAX_COUNT) { return `caps exceeds ${INSTANCE_CAPS_MAX_COUNT} entries`; }
  for (const cap of value) {
    if (typeof cap !== "string" || cap.trim() === "") { return "caps entries must be non-empty strings"; }
    if (cap.length > INSTANCE_CAPS_MAX_LEN) { return `caps entries exceed ${INSTANCE_CAPS_MAX_LEN} characters`; }
  }

  return null;
}

/** Decode stored caps JSON; only enrol writes rows, so garbage reads as []. */
function parseCaps(text: string,): string[] {
  const parsed: unknown = jsonParseOr(text, [],);
  return Array.isArray(parsed,) ? parsed.filter((c,): c is string => typeof c === "string") : [];
}

/** Map one registry row to the wire shape. */
function toInstanceProject(
  row: { instance_id: string; project_id: string; caps: string; last_heartbeat_at: string },
): InstanceProject {
  return {
    instanceId: row.instance_id,
    projectId: row.project_id,
    caps: parseCaps(row.caps,),
    lastHeartbeatAt: row.last_heartbeat_at,
  };
}

/**
 * Lifecycle guard for a non-bypass caller: the row is unbound (NULL) or
 * bound to the caller's credential. Parenthesized via `eb.or` — a raw
 * `and ... or ...` fragment would escape the instance/project filters.
 */
function credentialBindable(
  eb: ExpressionBuilder<DB, "instance_projects">,
  credentialId: string | null,
): ReturnType<typeof eb.or> | ReturnType<typeof eb> {
  return credentialId === null
    ? eb("credential_id", "is", null,)
    : eb.or([eb("credential_id", "is", null,), eb("credential_id", "=", credentialId,),],);
}

/**
 * Announce/enrol an instance on a project: upserts the row, refreshing
 * `caps` and `last_heartbeat_at`. The project row must already exist
 * (FK) — enrol never auto-registers a project. A non-bypass caller binds
 * the row to its credential and conflicts (typed error -> route 409) over
 * a row bound to another credential; a bypass caller rebinds any row.
 * With `preserveCredentialBinding`, inserts bind credential NULL and the
 * conflict update touches ONLY caps + heartbeat (the gossip-ingest shape):
 * a concurrent credential enrolment landing mid-announce is never rebound
 * to NULL. Callers validate instanceId/caps via
 * {@link instanceIdError}/{@link instanceCapsError} before opting in.
 */
export async function enrolInstanceProject(
  database: Kysely<DB>,
  input: {
    instanceId: string;
    projectId: string;
    caps?: string[];
    caller?: InstanceProjectCaller;
    preserveCredentialBinding?: boolean;
  },
): Promise<InstanceProject> {
  const now = new Date().toISOString();
  const capsResult = safeJsonStringify(input.caps ?? [],);
  if (!capsResult.ok) { throw new Error("caps must be JSON-serializable",); }
  const caps = capsResult.value;
  const caller: InstanceProjectCaller = input.caller ?? { credentialId: null, bypassCredentialBinding: true, };
  const credentialId = caller.credentialId ?? null;
  const selectRow = async (): Promise<
    | { instance_id: string; project_id: string; caps: string; last_heartbeat_at: string; credential_id: string | null }
    | undefined
  > =>
    database
      .selectFrom("instance_projects",)
      .selectAll()
      .where("instance_id", "=", input.instanceId,)
      .where("project_id", "=", input.projectId,)
      .executeTakeFirst();

  if (input.preserveCredentialBinding) {
    // Credential-preserving upsert (gossip-ingest shape): insert binds
    // NULL; conflict updates caps + heartbeat only, never credential_id.
    await database
      .insertInto("instance_projects",)
      .values({
        instance_id: input.instanceId,
        project_id: input.projectId,
        caps,
        last_heartbeat_at: now,
        credential_id: null,
      },)
      .onConflict((oc,) =>
        oc.columns(["instance_id", "project_id",],).doUpdateSet({
          caps,
          last_heartbeat_at: now,
        },)
      )
      .execute();

    return toInstanceProject((await selectRow())!,);
  }

  if (caller.bypassCredentialBinding) {
    await database
      .insertInto("instance_projects",)
      .values({
        instance_id: input.instanceId,
        project_id: input.projectId,
        caps,
        last_heartbeat_at: now,
        credential_id: credentialId,
      },)
      .onConflict((oc,) =>
        oc.columns(["instance_id", "project_id",],).doUpdateSet({
          caps,
          last_heartbeat_at: now,
          credential_id: credentialId,
        },)
      )
      .execute();

    return toInstanceProject((await selectRow())!,);
  }

  // ponytail: three single statements (conditional update, insert-or-nothing,
  // re-read/retry once) instead of a transaction — SQLite serializes writers,
  // so a concurrent enrol only re-reads as a conflict or a bindable NULL row.
  const conditionalUpdate = async (): Promise<bigint> => {
    const result = await database
      .updateTable("instance_projects",)
      .set({ caps, last_heartbeat_at: now, credential_id: credentialId, },)
      .where("instance_id", "=", input.instanceId,)
      .where("project_id", "=", input.projectId,)
      .where((eb,) => credentialBindable(eb, credentialId,))
      .executeTakeFirst();

    return result.numUpdatedRows;
  };

  if ((await conditionalUpdate()) === 0n) {
    const inserted = await database
      .insertInto("instance_projects",)
      .values({
        instance_id: input.instanceId,
        project_id: input.projectId,
        caps,
        last_heartbeat_at: now,
        credential_id: credentialId,
      },)
      .onConflict((oc,) => oc.columns(["instance_id", "project_id",],).doNothing())
      .executeTakeFirst();

    if (Number(inserted?.numInsertedOrUpdatedRows ?? 0n,) === 0) {
      const row = await selectRow();
      if (
        row === undefined || (row.credential_id !== null && row.credential_id !== credentialId) ||
        (await conditionalUpdate()) === 0n
      ) {
        throw new InstanceProjectCredentialConflictError(
          `Instance "${input.instanceId}" is already enrolled under a different credential in project "${input.projectId}"`,
        );
      }
    }
  }

  return toInstanceProject((await selectRow())!,);
}

/**
 * Bump an enrolment's heartbeat stamp only. Null when no row exists
 * (the route maps that to 404 — heartbeat never creates a row). A
 * non-bypass caller whose credential differs from the row's non-NULL
 * binding also reads null (route 404) — existence is never leaked.
 */
export async function touchInstanceProjectHeartbeat(
  database: Kysely<DB>,
  input: { instanceId: string; projectId: string; caller?: InstanceProjectCaller },
): Promise<InstanceProject | null> {
  const now = new Date().toISOString();
  const caller: InstanceProjectCaller = input.caller ?? { credentialId: null, bypassCredentialBinding: true, };
  let query = database
    .updateTable("instance_projects",)
    .set({ last_heartbeat_at: now, },)
    .where("instance_id", "=", input.instanceId,)
    .where("project_id", "=", input.projectId,);

  if (!caller.bypassCredentialBinding) {
    query = query.where((eb,) => credentialBindable(eb, caller.credentialId ?? null,));
  }

  const result = await query.executeTakeFirst();

  if (result.numUpdatedRows === 0n) { return null; }

  const row = await database
    .selectFrom("instance_projects",)
    .selectAll()
    .where("instance_id", "=", input.instanceId,)
    .where("project_id", "=", input.projectId,)
    .executeTakeFirst();

  return row === undefined ? null : toInstanceProject(row,);
}

/**
 * Enrolments for one project, `stale` computed at read (age past
 * INSTANCE_PROJECT_STALE_MS, or an unparseable stamp). Rows are never
 * deleted at read time; very stale credential-NULL rows are pruned at
 * gossip poll end (see pruneStaleInstanceProjects).
 */
export async function listInstanceProjects(
  database: Kysely<DB>,
  projectId: string,
): Promise<InstanceProjectListEntry[]> {
  const rows = await database
    .selectFrom("instance_projects",)
    .selectAll()
    .where("project_id", "=", projectId,)
    .orderBy("instance_id", "asc",)
    .execute();

  const now = Date.now();
  return rows.map((row,) => {
    const stamp = parseExpiryMs(row.last_heartbeat_at,);
    return {
      ...toInstanceProject(row,),
      stale: stamp === null || now - stamp > INSTANCE_PROJECT_STALE_MS,
    };
  },);
}

/**
 * Delete one enrolment; true when a row was removed. A non-bypass caller
 * whose credential differs from the row's non-NULL binding deletes
 * nothing (false -> route 404), indistinguishable from an unknown row.
 */
export async function revokeInstanceProject(
  database: Kysely<DB>,
  input: { instanceId: string; projectId: string; caller?: InstanceProjectCaller },
): Promise<boolean> {
  const caller: InstanceProjectCaller = input.caller ?? { credentialId: null, bypassCredentialBinding: true, };
  let query = database
    .deleteFrom("instance_projects",)
    .where("instance_id", "=", input.instanceId,)
    .where("project_id", "=", input.projectId,);

  if (!caller.bypassCredentialBinding) {
    query = query.where((eb,) => credentialBindable(eb, caller.credentialId ?? null,));
  }

  const result = await query.executeTakeFirst();

  return result.numDeletedRows > 0n;
}

/**
 * Delete credential-NULL enrolments whose heartbeat is strictly older
 * than the prune cutoff (now - maxAgeMs; default
 * INSTANCE_PROJECT_PRUNE_AFTER_MS). Single DELETE, returns rows removed.
 * All heartbeat writers stamp Date.toISOString() (fixed-width UTC), so
 * the lexicographic text comparison is chronological. No writer emits
 * an unparseable stamp; one comparing below the cutoff (e.g. "" ) is
 * removed, one above survives (reads flag it stale either way).
 */
export async function pruneStaleInstanceProjects(
  database: Kysely<DB>,
  opts?: { now?: () => number; maxAgeMs?: number },
): Promise<number> {
  const cutoff = toDate(
    (opts?.now?.() ?? Date.now()) - (opts?.maxAgeMs ?? INSTANCE_PROJECT_PRUNE_AFTER_MS),
  ).toISOString();

  const result = await database
    .deleteFrom("instance_projects",)
    .where("credential_id", "is", null,)
    .where("last_heartbeat_at", "<", cutoff,)
    .executeTakeFirst();

  return Number(result.numDeletedRows,);
}

// ── gossip transport for instance_projects ───────────────────────────────

/** Hard cap on enrolment entries one gossip advertisement may carry. */
export const GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES = 64;
const GOSSIP_PROJECT_ID_MAX_LEN = 256;

/** Outcome of one gossip ingest batch. */
export interface GossipInstanceProjectIngestSummary {
  stored: number;
  dropped: number;
  /** Revoked rows swept; present only when rows were deleted (additive-safe). */
  deleted?: number;
}

/**
 * Own enrolment rows for the gossip advertisement, bounded to the gossip
 * cap and ordered by project id (deterministic truncation).
 */
export async function listOwnInstanceProjectsForGossip(
  database: Kysely<DB>,
  instanceId: string,
): Promise<InstanceProject[]> {
  const rows = await database
    .selectFrom("instance_projects",)
    .selectAll()
    .where("instance_id", "=", instanceId,)
    .orderBy("project_id", "asc",)
    .limit(GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES,)
    .execute();

  return rows.map((row,) => toInstanceProject(row,));
}

/** Own enrolment row count (uncapped) for the gossip completeness signal. */
export async function countOwnInstanceProjectsForGossip(
  database: Kysely<DB>,
  instanceId: string,
): Promise<number> {
  const row = await database
    .selectFrom("instance_projects",)
    .select((eb,) => eb.fn.countAll<number>().as("n",))
    .where("instance_id", "=", instanceId,)
    .executeTakeFirst();

  return Number(row?.n ?? 0,);
}

/**
 * Delete sender-bound credential-NULL enrolments absent from a complete
 * revocation advertisement. The caller gates on completeness, so this
 * sweep only ever runs for provably complete lists. Never throws.
 */
async function sweepRevokedGossipEnrolments(
  database: Kysely<DB>,
  senderId: string,
  listedProjectIds: ReadonlySet<string>,
  log: ReturnType<typeof getChildLogger>,
): Promise<number> {
  try {
    let query = database
      .deleteFrom("instance_projects",)
      .where("instance_id", "=", senderId,)
      .where("credential_id", "is", null,);

    if (listedProjectIds.size > 0) {
      query = query.where("project_id", "not in", [...listedProjectIds,],);
    }

    const result = await query.executeTakeFirst();
    return Number(result.numDeletedRows,);
  } catch (error) {
    log?.warn("gossip enrolment revocation sweep failed", {
      senderInstanceId: senderId,
      error: String(error,),
    },);

    return 0;
  }
}

/**
 * Ingest enrolment entries gossiped by a peer. Sender binding: only
 * entries whose instanceId equals the sender identity (the instanceId
 * declared by the advertisement fetched from the known peer origin)
 * are stored; anything else is dropped and logged, never stored.
 * Credential preservation: inserts bind credential NULL and updates
 * never touch credential_id, so a credential-bound row keeps its
 * binding. Unknown projects are skipped and logged (no stub rows;
 * registries are per-instance). Heartbeats are stamped at receipt
 * time: the gossip cron polls every minute, well inside the 300 s
 * stale window, so peer clock skew never enters local rows. A bad
 * entry never fails the batch.
 *
 * Revocation: when the advertisement is provably complete (below),
 * sender-bound credential-NULL rows absent from the list are deleted.
 */
export async function ingestGossipInstanceProjects(
  database: Kysely<DB>,
  senderInstanceId: unknown,
  rawEntries: unknown,
  opts?: { now?: () => number; instanceProjectsTotal?: unknown },
): Promise<GossipInstanceProjectIngestSummary> {
  const log = getChildLogger("projects/gossip-enrolments",);
  const total = Array.isArray(rawEntries,) ? rawEntries.length : 0;
  const senderError = instanceIdError(senderInstanceId,);
  if (senderError !== null) {
    log?.warn("gossip enrolment batch dropped: invalid sender instanceId", {
      error: senderError,
      entries: total,
    },);

    return { stored: 0, dropped: total, };
  }

  if (!Array.isArray(rawEntries,)) { return { stored: 0, dropped: 0, }; }
  const senderId = senderInstanceId as string;
  const now = toDate(opts?.now?.() ?? Date.now(),).toISOString();
  const knownProjects = new Map<string, boolean>();
  let stored = 0;
  let dropped = total - Math.min(total, GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES,);
  const entries = rawEntries.slice(0, GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES,);
  // Deletion is allowed only for a provably complete advertisement:
  // total present, equal to the listed count, and within the cap.
  // Legacy/truncated advertisements never delete. Any malformed entry
  // (bad shape, mismatched sender, bad caps, failed upsert) suppresses
  // deletions for the batch; unknown-but-listed projects stay present.
  const advertisedTotal = opts?.instanceProjectsTotal;
  const complete = typeof advertisedTotal === "number" && Number.isInteger(advertisedTotal,) &&
    advertisedTotal >= 0 && advertisedTotal === total &&
    advertisedTotal <= GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES;

  const listedProjectIds = new Set<string>();
  let suppressDeletions = false;
  for (let index = 0; index < entries.length; index++) {
    const drop = (reason: string, invalid = true,): void => {
      dropped++;
      if (invalid) { suppressDeletions = true; }
      log?.warn("gossip enrolment entry dropped", { reason, index, senderInstanceId: senderId, },);
    };

    const raw: unknown = entries[index];
    if (typeof raw !== "object" || raw === null) {
      drop("entry is not an object",);
      continue;
    }

    const entry = raw as { instanceId?: unknown; projectId?: unknown; caps?: unknown };
    if (entry.instanceId !== senderId) {
      drop("entry instanceId does not match sender",);
      continue;
    }

    if (
      typeof entry.projectId !== "string" || entry.projectId.trim() === "" ||
      entry.projectId.length > GOSSIP_PROJECT_ID_MAX_LEN || /[\u0000-\u001f\u007f]/.test(entry.projectId,)
    ) {
      drop("invalid projectId",);
      continue;
    }

    const capsError = instanceCapsError(entry.caps,);
    if (capsError !== null) {
      drop(capsError,);
      continue;
    }

    const projectId = entry.projectId;
    listedProjectIds.add(projectId,);
    let known = knownProjects.get(projectId,);
    if (known === undefined) {
      const project = await database
        .selectFrom("projects",)
        .select("id",)
        .where("id", "=", projectId,)
        .executeTakeFirst();

      known = project !== undefined;
      knownProjects.set(projectId, known,);
    }

    if (!known) {
      drop("unknown project", false,);
      continue;
    }

    try {
      const capsResult = safeJsonStringify((entry.caps as string[] | undefined) ?? [],);
      if (!capsResult.ok) {
        drop("caps must be JSON-serializable",);
        continue;
      }

      const caps = capsResult.value;
      await database
        .insertInto("instance_projects",)
        .values({
          instance_id: senderId,
          project_id: projectId,
          caps,
          last_heartbeat_at: now,
          credential_id: null,
        },)
        .onConflict((oc,) =>
          oc.columns(["instance_id", "project_id",],).doUpdateSet({
            caps,
            last_heartbeat_at: now,
          },)
        )
        .execute();

      stored++;
    } catch (error) {
      drop(`upsert failed: ${String(error,)}`,);
    }
  }

  let deleted = 0;
  if (complete && !suppressDeletions) {
    deleted = await sweepRevokedGossipEnrolments(database, senderId, listedProjectIds, log,);
  }

  if (deleted > 0) {
    log?.warn("gossip enrolments deleted after complete revocation advertisement", {
      senderInstanceId: senderId,
      deleted,
      listed: listedProjectIds.size,
    },);
  }

  return deleted > 0 ? { stored, dropped, deleted, } : { stored, dropped, };
}
