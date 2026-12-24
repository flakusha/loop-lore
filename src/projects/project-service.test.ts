// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * project-service.test.ts — LIVE probe + registry cache against a scratch
 * git fixture: master + one tree/ worktree + one sibling-placement
 * worktree (outside tree/), the sibling left dirty.
 *
 * Resource contract (parallel-safe): unique mkdtemp roots under the repo
 * scratch dir, own test DB, removed in afterAll. No ports, no env, no sleeps.
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { execFileSync, } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile, } from "node:fs/promises";
import { join, } from "node:path";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { appTmpRoot, } from "../test-utils/tmp-root";
import {
  clearProjectProbeCache,
  enrolInstanceProject,
  filterSummaryToScope,
  INSTANCE_PROJECT_PRUNE_AFTER_MS,
  instanceCapsError,
  instanceIdError,
  InstanceProjectCredentialConflictError,
  ledgerOwnerLaneFor,
  listCachedProjects,
  listInstanceProjects,
  probeProject,
  type ProjectScope,
  pruneStaleInstanceProjects,
  revokeInstanceProject,
  syncProject,
  syncProjectById,
  touchInstanceProjectHeartbeat,
} from "./project-service";

let fixture: TestDb;
let projectRoot: string;
let master: string;

function git(args: string[], cwd: string,): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", },).trim();
}

/** Build master + tree worktree + sibling worktree; sibling left dirty. */
async function buildFixture(): Promise<void> {
  projectRoot = await mkdtemp(join(appTmpRoot("projects",), "proj-",),);
  master = join(projectRoot, "master",);
  execFileSync("git", ["init", "-b", "main", master,], { encoding: "utf8", },);
  git(["config", "user.email", "probe@example.invalid",], master,);
  git(["config", "user.name", "Probe",], master,);
  await writeFile(join(master, "seed.txt",), "seed\n",);
  await writeFile(join(master, ".gitignore",), "/tree/\n",);
  await writeFile(join(master, ".loop-lore-project",), "11111111-2222-4333-8444-555555555555\n",);
  git(["add", "seed.txt", ".gitignore", ".loop-lore-project",], master,);
  git(["commit", "-m", "seed",], master,);
  git(["remote", "add", "cred", "https://user:SECRET_TOKEN@github.example/o/r.git?token=SECRET2",], master,);
  git(
    ["remote", "set-url", "--push", "cred", "https://user:SECRET_TOKEN@github.example/o/push.git?token=SECRET2",],
    master,
  );

  git(["remote", "add", "scp", "git@github.example:o/r.git",], master,);
  git(["remote", "add", "local", "/srv/remotes/local.git",], master,);
  git(["worktree", "add", join(master, "tree", "feat-tree",), "-b", "feat-tree",], master,);
  git(["worktree", "add", join(projectRoot, "feat-sib",), "-b", "feat-sib",], master,);
  await writeFile(join(projectRoot, "feat-sib", "seed.txt",), "dirty\n",);
}

beforeAll(async () => {
  fixture = await createTestDb();
  await buildFixture();
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
  await rm(projectRoot, { recursive: true, force: true, },);
},);

describe("probeProject — LIVE tier", () => {
  it("lists master + tree + sibling worktrees with tier labels and rollup", () => {
    const summary = probeProject(master,);
    expect(summary.freshness,).toBe("live",);
    expect(summary.probedAt,).not.toBeNull();
    expect(summary.worktrees,).toHaveLength(3,);
    expect(summary.rollup,).toEqual(
      expect.objectContaining({ worktrees: 3, dirty: 1, unpushedCommits: 0, locked: 0, },),
    );

    expect(summary.rollup.lastActivityAt,).not.toBeNull();
    const latestCommitMs = Math.max(
      ...summary.worktrees.flatMap((w,) => w.recentCommits.map((c,) => Date.parse(c.date,))),
    );

    expect(Date.parse(summary.rollup.lastActivityAt!,),).toBeGreaterThanOrEqual(latestCommitMs,);

    const byRef = new Map(summary.worktrees.map((w,) => [w.ref, w,] as const),);
    expect(byRef.get("master",)?.isMaster,).toBe(true,);
    expect(byRef.get("master",)?.branch,).toBe("main",);
    expect(byRef.get("master",)?.shaShort?.length,).toBe(12,);
    expect(byRef.get("feat-tree",)?.dirtyState,).toBe("clean",);
    expect(byRef.get("feat-sib",)?.dirtyState,).toBe("dirty",);
    expect(byRef.get("feat-sib",)?.dirtyFiles,).toBeGreaterThanOrEqual(1,);
    expect(byRef.get("feat-sib",)?.freshness,).toBe("live",);
    expect(summary.worktrees.every((w,) => typeof w.diskBytes === "number" && w.diskBytes! > 0),).toBe(true,);
    expect(byRef.get("feat-sib",)?.absPath.startsWith(projectRoot,),).toBe(true,);
  });
});

describe("syncProject — registry cache", () => {
  it("upserts idempotently: a second sync keeps one project and three rows", async () => {
    const lane = (ref: string,): string | null => ref === "feat-sib" ? "lane-sib" : null;
    const first = await syncProject(fixture.db, master, lane,);
    const second = await syncProject(fixture.db, master, lane,);
    expect(second.id,).toBe(first.id,);

    const projectRows = await fixture.db.selectFrom("projects",).selectAll().execute();
    expect(projectRows,).toHaveLength(1,);
    const wtRows = await fixture.db.selectFrom("project_worktrees",).selectAll().execute();
    expect(wtRows,).toHaveLength(3,);
    expect(wtRows.find((r,) => r.rel_path.endsWith("feat-sib",))?.owner_lane,).toBe("lane-sib",);
    expect(wtRows.find((r,) => r.rel_path.endsWith("feat-sib",))?.dirty_state,).toBe("dirty",);
    expect(wtRows.every((r,) => r.probed_at !== null),).toBe(true,);
  });

  it("listCachedProjects serves the CACHE tier with stored stamps", async () => {
    const cached = await listCachedProjects(fixture.db,);
    expect(cached,).toHaveLength(1,);
    expect(cached[0]?.freshness,).toBe("cached",);
    expect(cached[0]?.probedAt,).not.toBeNull();
    expect(cached[0]?.worktrees,).toHaveLength(3,);
    expect(cached[0]?.worktrees.every((w,) => w.freshness === "cached"),).toBe(true,);
    expect(cached[0]?.worktrees.every((w,) => w.diskBytes === null),).toBe(true,);
    expect(cached[0]?.rollup.dirty,).toBe(1,);
    expect(cached[0]?.remotes,).toEqual([],);
  });
});

describe("stable projectId + git facts", () => {
  it("caches the tracked id locally and stays stable across probes", () => {
    const first = probeProject(master,);
    const stored = git(
      ["config", "--file", join(master, ".git", "config",), "--get", "loop-lore.projectId",],
      master,
    );

    expect(stored,).toBe(first.id,);
    expect(first.identityKey.startsWith("prj_",),).toBe(true,);
    expect(first.id,).not.toBe(first.identityKey,);
    expect(probeProject(master,).id,).toBe(first.id,);
  });

  it("probes recent commits and diff shortstat per worktree", () => {
    const summary = probeProject(master,);
    const masterWt = summary.worktrees.find((w,) => w.ref === "master");
    expect(masterWt?.recentCommits[0]?.subject,).toBe("seed",);
    const sib = summary.worktrees.find((w,) => w.ref === "feat-sib");
    expect(sib?.diffShortstat,).toContain("1 file changed",);
    expect(summary.worktrees.every((w,) => Array.isArray(w.recentCommits,)),).toBe(true,);
  });
});

describe("tracked-file project identity (D-4)", () => {
  const TRACKED = "11111111-2222-4333-8444-555555555555";
  const OTHER = "66666666-7777-4888-8999-000000000000";
  const CACHED = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const v1File = (id: string, extra: Record<string, unknown> = {},): string =>
    `${JSON.stringify({ v: 1, id, createdAt: "2026-01-01T00:00:00.000Z", ...extra, },)}\n`;

  const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

  async function scratchRepo(files: Record<string, string>,): Promise<{ root: string; repo: string }> {
    const root = await mkdtemp(join(appTmpRoot("projects",), "identity-",),);
    const repo = join(root, "repo",);
    execFileSync("git", ["init", "-b", "main", repo,], { encoding: "utf8", },);
    git(["config", "user.email", "probe@example.invalid",], repo,);
    git(["config", "user.name", "Probe",], repo,);
    for (const [name, content,] of Object.entries(files,)) {
      await writeFile(join(repo, name,), content,);
    }

    git(["add", "-A",], repo,);
    git(["commit", "-m", "seed",], repo,);
    return { root, repo, };
  }

  function cachedId(repo: string,): string {
    return git(["config", "--file", join(repo, ".git", "config",), "--get", "loop-lore.projectId",], repo,);
  }

  it("legacy bare-UUID tracked file wins over a differing cached id, refreshes cache, and is not rewritten", async () => {
    const { root, repo, } = await scratchRepo({ "seed.txt": "seed\n", ".loop-lore-project": `${TRACKED}\n`, },);
    try {
      git(["config", "loop-lore.projectId", OTHER,], repo,);
      expect(probeProject(repo,).id,).toBe(TRACKED,);
      expect(cachedId(repo,),).toBe(TRACKED,);
      expect((await readFile(join(repo, ".loop-lore-project",), "utf8",)).trim(),).toBe(TRACKED,);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });

  it("JSON v1 file (unknown fields ignored, createdAt optional) wins over differing cache and refreshes it", async () => {
    const noCreatedAt = `${JSON.stringify({ v: 1, id: TRACKED, futureField: true, },)}\n`;
    const { root, repo, } = await scratchRepo({ "seed.txt": "seed\n", ".loop-lore-project": noCreatedAt, },);
    try {
      git(["config", "loop-lore.projectId", OTHER,], repo,);
      expect(probeProject(repo,).id,).toBe(TRACKED,);
      expect(cachedId(repo,),).toBe(TRACKED,);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });

  it("cached id wins when the tracked file is absent and is backfilled", async () => {
    const { root, repo, } = await scratchRepo({ "seed.txt": "seed\n", },);
    try {
      git(["config", "loop-lore.projectId", CACHED,], repo,);
      expect(probeProject(repo,).id,).toBe(CACHED,);
      const backfilled = JSON.parse(await readFile(join(repo, ".loop-lore-project",), "utf8",),) as {
        v: unknown;
        id: unknown;
        createdAt: unknown;
      };

      expect(backfilled.v,).toBe(1,);
      expect(backfilled.id,).toBe(CACHED,);
      expect(backfilled.createdAt,).toMatch(ISO_RE,);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });

  it("minting writes both the tracked file and the local cache", async () => {
    const { root, repo, } = await scratchRepo({ "seed.txt": "seed\n", },);
    try {
      const summary = probeProject(repo,);
      expect(summary.id,).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,);
      const mintedText = await readFile(join(repo, ".loop-lore-project",), "utf8",);
      expect(mintedText.endsWith("\n",),).toBe(true,);
      expect(mintedText.trim().includes("\n",),).toBe(false,);
      const minted = JSON.parse(mintedText,) as { v: unknown; id: unknown; createdAt: unknown };
      expect(minted.v,).toBe(1,);
      expect(minted.id,).toBe(summary.id,);
      expect(minted.createdAt,).toMatch(ISO_RE,);
      expect(cachedId(repo,),).toBe(summary.id,);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });

  it("a garbage tracked file falls through to the cached id", async () => {
    const { root, repo, } = await scratchRepo({ "seed.txt": "seed\n", ".loop-lore-project": "not a uuid\n", },);
    try {
      git(["config", "loop-lore.projectId", CACHED,], repo,);
      expect(probeProject(repo,).id,).toBe(CACHED,);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });

  it("garbage JSON, wrong-shape JSON, and v=2 tracked files fall through to the cached id", async () => {
    const cases = [
      "{not json\n",
      `${JSON.stringify({ v: 1, id: "not-a-uuid", },)}\n`,
      `${JSON.stringify({ id: TRACKED, },)}\n`,
      `${JSON.stringify({ v: 2, id: TRACKED, createdAt: "2026-01-01T00:00:00.000Z", },)}\n`,
    ];

    for (const content of cases) {
      const { root, repo, } = await scratchRepo({ "seed.txt": "seed\n", ".loop-lore-project": content, },);
      try {
        git(["config", "loop-lore.projectId", CACHED,], repo,);
        expect(probeProject(repo,).id,).toBe(CACHED,);
      } finally {
        await rm(root, { recursive: true, force: true, },);
      }
    }
  });

  it("two clones sharing the JSON v1 tracked file agree on the id (cross-machine)", async () => {
    const { root, repo, } = await scratchRepo({ "seed.txt": "seed\n", ".loop-lore-project": v1File(TRACKED,), },);
    try {
      const cloneA = join(root, "clone-a",);
      const cloneB = join(root, "clone-b",);
      execFileSync("git", ["clone", "-q", repo, cloneA,], { encoding: "utf8", },);
      execFileSync("git", ["clone", "-q", repo, cloneB,], { encoding: "utf8", },);
      expect(probeProject(cloneA,).id,).toBe(TRACKED,);
      expect(probeProject(cloneB,).id,).toBe(TRACKED,);
      expect(cachedId(cloneB,),).toBe(TRACKED,);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });

  it("bare repo falls back to the cache/hash path without throwing", async () => {
    const { root, repo, } = await scratchRepo({ "seed.txt": "seed\n", },);
    try {
      const bare = join(root, "bare.git",);
      execFileSync("git", ["clone", "-q", "--bare", repo, bare,], { encoding: "utf8", },);
      git(["config", "--file", join(bare, "config",), "loop-lore.projectId", CACHED,], bare,);
      expect(probeProject(bare,).id,).toBe(CACHED,);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });
});

describe("syncProjectById — identityKey + stale cache", () => {
  it("accepts the identityKey and serves cache-stale when probing fails", async () => {
    const synced = await syncProject(fixture.db, master,);
    const byKey = await syncProjectById(fixture.db, synced.identityKey,);
    expect(byKey?.id,).toBe(synced.id,);

    clearProjectProbeCache();
    const hidden = join(master, ".git.hidden",);
    await rename(join(master, ".git",), hidden,);
    try {
      const stale = await syncProjectById(fixture.db, synced.id,);
      expect(stale?.freshness,).toBe("cache-stale",);
      expect(stale?.worktrees,).toHaveLength(3,);
      expect(stale?.worktrees.every((w,) => w.freshness === "cache-stale"),).toBe(true,);
      expect(stale?.remotes,).toEqual([],);
    } finally {
      await rename(hidden, join(master, ".git",),);
    }

    expect(await syncProjectById(fixture.db, "prj_missing",),).toBeNull();
  });
});

describe("worktree-granular scope filtering", () => {
  const scopeFeatTree: ProjectScope = { worktreeRefs: new Set(["feat-tree",],), worktreeAbsPaths: new Set(), };

  it("filters cache-tier and live-by-id summaries; rollup covers visible only", async () => {
    const synced = await syncProject(fixture.db, master,);
    const cached = await listCachedProjects(fixture.db, scopeFeatTree,);
    expect(cached,).toHaveLength(1,);
    expect(cached[0]?.worktrees.map((w,) => w.ref),).toEqual(["feat-tree",],);
    // feat-sib is dirty in the full summary; visible-only rollup excludes it.
    expect(cached[0]?.rollup,).toEqual(expect.objectContaining({ worktrees: 1, dirty: 0, },),);

    const live = await syncProjectById(fixture.db, synced.id, undefined, undefined, scopeFeatTree,);
    expect(live?.worktrees.map((w,) => w.ref),).toEqual(["feat-tree",],);
    expect(typeof live?.worktrees[0]?.diskBytes,).toBe("number",);
    expect(live?.worktrees[0]?.diskBytes,).toBeGreaterThan(0,);
    const extFiltered = filterSummaryToScope(synced, { ...scopeFeatTree, stripCommonDir: true, },);
    expect(extFiltered.worktrees[0]?.diskBytes,).toBe(synced.worktrees.find((w,) => w.ref === "feat-tree")?.diskBytes,);
    expect(live?.rollup.worktrees,).toBe(1,);
    expect(live?.rollup.dirty,).toBe(0,);

    const none: ProjectScope = { worktreeRefs: new Set(), worktreeAbsPaths: new Set(), };
    expect(await syncProjectById(fixture.db, synced.id, undefined, undefined, none,),).toBeNull();
    expect(await listCachedProjects(fixture.db, none,),).toEqual([],);
  });

  it("filtered copies never mutate probed/cached input; admin reads stay full", async () => {
    clearProjectProbeCache();
    const full = await syncProject(fixture.db, master,);
    expect(full.worktrees,).toHaveLength(3,);
    const filtered = filterSummaryToScope(full, scopeFeatTree,);
    expect(filtered,).not.toBe(full,);
    expect(filtered.worktrees.map((w,) => w.ref),).toEqual(["feat-tree",],);
    expect(full.worktrees,).toHaveLength(3,);
    expect(filterSummaryToScope(full, undefined,),).toBe(full,);

    const scoped = await syncProjectById(fixture.db, full.id, undefined, undefined, scopeFeatTree,);
    expect(scoped?.worktrees,).toHaveLength(1,);
    // Probe-cache tier: the scoped read above must not shrink this.
    const adminProbed = await syncProject(fixture.db, master,);
    expect(adminProbed.worktrees,).toHaveLength(3,);
    const adminCached = await listCachedProjects(fixture.db,);
    expect(adminCached[0]?.worktrees,).toHaveLength(3,);
  });

  it("stripCommonDir scope nulls commonDir on copies only (live, cached, input)", async () => {
    clearProjectProbeCache();
    const full = await syncProject(fixture.db, master,);
    const stripScope: ProjectScope = { ...scopeFeatTree, stripCommonDir: true, };
    const filtered = filterSummaryToScope(full, stripScope,);
    expect(filtered.commonDir,).toBeNull();
    expect(full.commonDir,).not.toBeNull();
    expect(filterSummaryToScope(full, scopeFeatTree,).commonDir,).toBe(full.commonDir,);

    const cached = await listCachedProjects(fixture.db, stripScope,);
    expect(cached[0]?.commonDir,).toBeNull();
    const live = await syncProjectById(fixture.db, full.id, undefined, undefined, stripScope,);
    expect(live?.commonDir,).toBeNull();

    // Cache/probe tiers keep the real value for unstripped readers.
    expect((await syncProject(fixture.db, master,)).commonDir,).toBe(full.commonDir,);
    expect((await listCachedProjects(fixture.db,))[0]?.commonDir,).toBe(full.commonDir,);
  });
});

describe("syncProject — 5 s probe cache", () => {
  it("serves the cached probe within the TTL and re-probes when forced", async () => {
    clearProjectProbeCache();
    const first = await syncProject(fixture.db, master,);
    expect(first.worktrees.find((w,) => w.ref === "master")?.dirtyState,).toBe("clean",);
    expect(first.rollup.lastActivityAt,).not.toBeNull();
    expect(Date.parse(first.rollup.lastActivityAt!,),).toBeGreaterThanOrEqual(
      Date.parse(first.probedAt!,) - 86_400_000,
    );

    await writeFile(join(master, "seed.txt",), "dirty-cache\n",);
    try {
      const cached = await syncProject(fixture.db, master,);
      expect(cached.probedAt,).toBe(first.probedAt,);
      expect(cached.worktrees.find((w,) => w.ref === "master")?.dirtyState,).toBe("clean",);
      const forced = await syncProject(fixture.db, master, undefined, { forceProbe: true, },);
      expect(forced.worktrees.find((w,) => w.ref === "master")?.dirtyState,).toBe("dirty",);
    } finally {
      await writeFile(join(master, "seed.txt",), "seed\n",);
      clearProjectProbeCache();
    }
  });
});

describe("probeProject — remotes facts (credential-redacted)", () => {
  it("redacts credential remotes on every surface string and keeps scp/local shapes", () => {
    const summary = probeProject(master,);
    const byName = new Map(summary.remotes.map((r,) => [r.name, r,] as const),);
    expect(summary.remotes,).toHaveLength(3,);
    expect(byName.get("cred",),).toEqual({
      name: "cred",
      fetchUrl: "https://github.example/o/r.git",
      pushUrl: "https://github.example/o/push.git",
    },);

    expect(byName.get("scp",)?.fetchUrl,).toBe("github.example:o/r.git",);
    expect(byName.get("local",)?.fetchUrl,).toBe("/srv/remotes/local.git",);
    const serialized = JSON.stringify(summary,);
    expect(serialized,).not.toContain("SECRET_TOKEN",);
    expect(serialized,).not.toContain("SECRET2",);
  });

  it("returns [] for an empty-remotes repo without throwing", async () => {
    const emptyRoot = await mkdtemp(join(appTmpRoot("projects",), "empty-",),);
    try {
      const repo = join(emptyRoot, "repo",);
      execFileSync("git", ["init", "-b", "main", repo,], { encoding: "utf8", },);
      expect(probeProject(repo,).remotes,).toEqual([],);
    } finally {
      await rm(emptyRoot, { recursive: true, force: true, },);
    }
  });
});

describe("probe robustness — residual P1 fixes", () => {
  it("stores the first redacted remote as remote_hint, credential-free", async () => {
    await syncProject(fixture.db, master,);
    const rows = await fixture.db.selectFrom("projects",).selectAll().execute();
    expect(rows[0]?.remote_hint,).toBe("https://github.example/o/r.git",);
    expect(rows[0]?.remote_hint,).not.toContain("SECRET",);
  });

  it("keeps a ..dots sibling rel_path relative", async () => {
    const root = await mkdtemp(join(appTmpRoot("projects",), "dots-",),);
    try {
      const repo = join(root, "master",);
      execFileSync("git", ["init", "-b", "main", repo,], { encoding: "utf8", },);
      const git = (args: string[],): void => {
        execFileSync("git", args, { cwd: repo, encoding: "utf8", },);
      };

      git(["config", "user.email", "probe@example.invalid",],);
      git(["config", "user.name", "Probe",],);
      await writeFile(join(repo, "seed.txt",), "seed\n",);
      git(["add", "seed.txt",],);
      git(["commit", "-m", "seed",],);
      git(["worktree", "add", join(root, "..dots",), "-b", "dots",],);
      const summary = probeProject(repo,);
      const dots = summary.worktrees.find((w,) => w.ref === "..dots");
      expect(dots?.relPath,).toBe("..dots",);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });

  it("parses a tab in the commit subject without shifting the date", async () => {
    const root = await mkdtemp(join(appTmpRoot("projects",), "tab-",),);
    try {
      const repo = join(root, "repo",);
      execFileSync("git", ["init", "-b", "main", repo,], { encoding: "utf8", },);
      const git = (args: string[],): void => {
        execFileSync("git", args, { cwd: repo, encoding: "utf8", },);
      };

      git(["config", "user.email", "probe@example.invalid",],);
      git(["config", "user.name", "Probe",],);
      await writeFile(join(repo, "seed.txt",), "seed\n",);
      git(["add", "seed.txt",],);
      git(["commit", "-m", "has\ttab",],);
      const summary = probeProject(repo,);
      const commit = summary.worktrees[0]?.recentCommits[0];
      expect(commit?.subject,).toBe("has\ttab",);
      expect(commit?.date,).toMatch(/^\d{4}-\d{2}-\d{2}$/,);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });
});

describe("ledgerOwnerLaneFor — bounded tail resolver", () => {
  it("returns null when the ledger is missing", () => {
    expect(ledgerOwnerLaneFor(join(projectRoot, "nope",),)("feat-sib",),).toBeNull();
  });

  it("maps the latest lane per branch from a fixture ledger", async () => {
    const treeDir = join(master, "tree",);
    await mkdir(treeDir, { recursive: true, },);
    const ledger = join(treeDir, ".ledger.jsonl",);
    await writeFile(
      ledger,
      `${JSON.stringify({ branch: "feat-sib", lane: "lane-old", },)}\n` +
        `${JSON.stringify({ branch: "feat-tree", cmd: "git", },)}\n` +
        `${JSON.stringify({ branch: "feat-sib", owner_lane: "lane-new", },)}\n`,
    );

    try {
      const resolveLane = ledgerOwnerLaneFor(master,);
      expect(resolveLane("feat-sib",),).toBe("lane-new",);
      expect(resolveLane("feat-tree",),).toBeNull();
      expect(resolveLane("nope",),).toBeNull();
    } finally {
      await rm(ledger, { force: true, },);
    }
  });
});

describe("instance_projects enrolment (D-5 service)", () => {
  it("enrol upserts caps+heartbeat, touch bumps only, list flags stale, revoke deletes", async () => {
    const summary = await syncProject(fixture.db, master,);
    const projectId = summary.id;
    const instanceId = "svc-inst:1";

    const enrolled = await enrolInstanceProject(fixture.db, { instanceId, projectId, caps: ["chat",], },);
    expect(enrolled.caps,).toEqual(["chat",],);
    expect(Number.isNaN(Date.parse(enrolled.lastHeartbeatAt,),),).toBe(false,);

    const again = await enrolInstanceProject(fixture.db, { instanceId, projectId, caps: ["rag",], },);
    expect(again.caps,).toEqual(["rag",],);
    expect(await listInstanceProjects(fixture.db, projectId,),).toHaveLength(1,);

    const backdated = new Date(Date.now() - 600_000,).toISOString();
    await fixture.db.updateTable("instance_projects",)
      .set({ last_heartbeat_at: backdated, },)
      .where("instance_id", "=", instanceId,)
      .execute();

    const touched = await touchInstanceProjectHeartbeat(fixture.db, { instanceId, projectId, },);
    expect(touched?.lastHeartbeatAt !== undefined && touched.lastHeartbeatAt > backdated,).toBe(true,);
    expect(touched?.caps,).toEqual(["rag",],);
    expect(await touchInstanceProjectHeartbeat(fixture.db, { instanceId: "svc-inst:missing", projectId, },),)
      .toBeNull();

    const fresh = await listInstanceProjects(fixture.db, projectId,);
    expect(fresh[0]?.stale,).toBe(false,);

    await fixture.db.updateTable("instance_projects",)
      .set({ last_heartbeat_at: backdated, },)
      .where("instance_id", "=", instanceId,)
      .execute();

    const stale = await listInstanceProjects(fixture.db, projectId,);
    expect(stale[0]?.stale,).toBe(true,);

    expect(await revokeInstanceProject(fixture.db, { instanceId, projectId, },),).toBe(true,);
    expect(await listInstanceProjects(fixture.db, projectId,),).toEqual([],);
    expect(await revokeInstanceProject(fixture.db, { instanceId, projectId, },),).toBe(false,);
  });

  it("credential binding: owner lifecycle, other credential conflict/404-collapse, admin rebind to NULL", async () => {
    const summary = await syncProject(fixture.db, master,);
    const projectId = summary.id;
    const callerA = { credentialId: "cred-a", };
    const callerB = { credentialId: "cred-b", };
    const admin = { credentialId: null, bypassCredentialBinding: true, };
    const instanceId = "svc-inst:cred";

    const enrolled = await enrolInstanceProject(fixture.db, { instanceId, projectId, caller: callerA, },);
    expect(enrolled,).not.toHaveProperty("credentialId",);
    expect(enrolled,).not.toHaveProperty("credential_id",);
    expect((await listInstanceProjects(fixture.db, projectId,)).find((r,) => r.instanceId === instanceId),)
      .not.toHaveProperty("credentialId",);

    await expect(enrolInstanceProject(fixture.db, { instanceId, projectId, caller: callerB, },),)
      .rejects.toBeInstanceOf(InstanceProjectCredentialConflictError,);

    expect(await touchInstanceProjectHeartbeat(fixture.db, { instanceId, projectId, caller: callerB, },),).toBeNull();
    expect(await revokeInstanceProject(fixture.db, { instanceId, projectId, caller: callerB, },),).toBe(false,);

    // Same credential, second instance on the same project: both owned.
    await enrolInstanceProject(fixture.db, { instanceId: "svc-inst:cred-2", projectId, caller: callerA, },);
    expect((await touchInstanceProjectHeartbeat(fixture.db, { instanceId, projectId, caller: callerA, },))?.instanceId,)
      .toBe(instanceId,);

    expect(
      (await touchInstanceProjectHeartbeat(fixture.db, { instanceId: "svc-inst:cred-2", projectId, caller: callerA, },))
        ?.instanceId,
    ).toBe("svc-inst:cred-2",);

    // Admin enrol over the A-owned row succeeds and rebinds to NULL.
    await enrolInstanceProject(fixture.db, { instanceId, projectId, caller: admin, },);
    expect((await touchInstanceProjectHeartbeat(fixture.db, { instanceId, projectId, caller: callerB, },))?.instanceId,)
      .toBe(instanceId,);

    expect(await revokeInstanceProject(fixture.db, { instanceId: "svc-inst:cred-2", projectId, caller: admin, },),)
      .toBe(true,);

    // After revoke the other credential enrols fresh and owns the row.
    expect(await revokeInstanceProject(fixture.db, { instanceId, projectId, caller: callerB, },),).toBe(true,);
    await enrolInstanceProject(fixture.db, { instanceId, projectId, caller: callerB, },);
    expect(await touchInstanceProjectHeartbeat(fixture.db, { instanceId, projectId, caller: callerA, },),).toBeNull();
    expect(await revokeInstanceProject(fixture.db, { instanceId, projectId, caller: callerB, },),).toBe(true,);
  });

  it("preserving enrol: bound row keeps credential, new row binds NULL, caps+heartbeat refresh", async () => {
    const summary = await syncProject(fixture.db, master,);
    const projectId = summary.id;
    const boundId = "svc-inst:preserve-bound";
    const freshId = "svc-inst:preserve-fresh";

    await enrolInstanceProject(fixture.db, {
      instanceId: boundId,
      projectId,
      caps: ["chat",],
      caller: { credentialId: "cred-owner", },
    },);

    const backdated = new Date(Date.now() - 600_000,).toISOString();
    await fixture.db.updateTable("instance_projects",)
      .set({ last_heartbeat_at: backdated, },)
      .where("instance_id", "=", boundId,)
      .execute();

    const again = await enrolInstanceProject(fixture.db, {
      instanceId: boundId,
      projectId,
      caps: ["rag",],
      preserveCredentialBinding: true,
    },);

    expect(again.caps,).toEqual(["rag",],);
    expect(again.lastHeartbeatAt > backdated,).toBe(true,);
    const boundRaw = await fixture.db
      .selectFrom("instance_projects",)
      .selectAll()
      .where("instance_id", "=", boundId,)
      .where("project_id", "=", projectId,)
      .executeTakeFirst();

    expect(boundRaw?.credential_id,).toBe("cred-owner",);
    expect(JSON.parse(boundRaw!.caps,) as string[],).toEqual(["rag",],);

    await enrolInstanceProject(fixture.db, {
      instanceId: freshId,
      projectId,
      caps: ["chat",],
      preserveCredentialBinding: true,
    },);

    const freshRaw = await fixture.db
      .selectFrom("instance_projects",)
      .selectAll()
      .where("instance_id", "=", freshId,)
      .where("project_id", "=", projectId,)
      .executeTakeFirst();

    expect(freshRaw?.credential_id,).toBeNull();

    // Bypass path unchanged: it still rebinds the bound row to NULL.
    await enrolInstanceProject(fixture.db, {
      instanceId: boundId,
      projectId,
      caller: { credentialId: null, bypassCredentialBinding: true, },
    },);

    const rebound = await fixture.db
      .selectFrom("instance_projects",)
      .selectAll()
      .where("instance_id", "=", boundId,)
      .where("project_id", "=", projectId,)
      .executeTakeFirst();

    expect(rebound?.credential_id,).toBeNull();
  });

  it("prune deletes only credential-NULL rows older than the cutoff; boundary and credential-bound rows kept", async () => {
    const summary = await syncProject(fixture.db, master,);
    const projectId = summary.id;
    await fixture.db.deleteFrom("instance_projects",).execute();
    const nowMs = Date.now();
    const enrolStale = async (
      instanceId: string,
      heartbeatMsAgo: number,
      caller?: { credentialId: string },
    ): Promise<void> => {
      await enrolInstanceProject(fixture.db, { instanceId, projectId, ...(caller ? { caller, } : {}), },);
      await fixture.db
        .updateTable("instance_projects",)
        .set({ last_heartbeat_at: new Date(nowMs - heartbeatMsAgo,).toISOString(), },)
        .where("instance_id", "=", instanceId,)
        .execute();
    };

    await enrolStale("prune-old", INSTANCE_PROJECT_PRUNE_AFTER_MS + 1,);
    await enrolStale("prune-boundary", INSTANCE_PROJECT_PRUNE_AFTER_MS,);
    await enrolStale("prune-fresh", 1_000,);
    await enrolStale("prune-cred", INSTANCE_PROJECT_PRUNE_AFTER_MS + 1_000, { credentialId: "cred-owner", },);

    expect(await pruneStaleInstanceProjects(fixture.db, { now: () => nowMs, },),).toBe(1,);

    const remaining = await fixture.db
      .selectFrom("instance_projects",)
      .selectAll()
      .orderBy("instance_id", "asc",)
      .execute();

    expect(remaining.map((r,) => r.instance_id),).toEqual(["prune-boundary", "prune-cred", "prune-fresh",],);
    expect(remaining.find((r,) => r.instance_id === "prune-cred")?.credential_id,).toBe("cred-owner",);
  });

  it("prune honours injected maxAgeMs; empty table returns 0", async () => {
    const summary = await syncProject(fixture.db, master,);
    const projectId = summary.id;
    await fixture.db.deleteFrom("instance_projects",).execute();
    expect(await pruneStaleInstanceProjects(fixture.db,),).toBe(0,);

    const nowMs = Date.now();
    const enrolStale = async (instanceId: string, heartbeatMsAgo: number,): Promise<void> => {
      await enrolInstanceProject(fixture.db, { instanceId, projectId, },);
      await fixture.db
        .updateTable("instance_projects",)
        .set({ last_heartbeat_at: new Date(nowMs - heartbeatMsAgo,).toISOString(), },)
        .where("instance_id", "=", instanceId,)
        .execute();
    };

    await enrolStale("prune-custom-old", 2_000,);
    await enrolStale("prune-custom-fresh", 500,);

    expect(await pruneStaleInstanceProjects(fixture.db, { now: () => nowMs, maxAgeMs: 1_000, },),).toBe(1,);
    expect((await listInstanceProjects(fixture.db, projectId,)).map((r,) => r.instanceId),).toEqual([
      "prune-custom-fresh",
    ],);
  });

  it("validators bound instanceId and caps", () => {
    expect(instanceIdError("",),).not.toBeNull();
    expect(instanceIdError("x".repeat(257,),),).not.toBeNull();
    expect(instanceIdError("ok:1",),).toBeNull();
    expect(instanceCapsError(undefined,),).toBeNull();
    expect(instanceCapsError("nope",),).not.toBeNull();
    expect(instanceCapsError(Array.from({ length: 33, }, () => "cap",),),).not.toBeNull();
    expect(instanceCapsError(["x".repeat(129,),],),).not.toBeNull();
    expect(instanceCapsError(["chat",],),).toBeNull();
  });
});
