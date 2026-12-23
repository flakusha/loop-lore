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
import { mkdtemp, rm, writeFile, } from "node:fs/promises";
import { join, } from "node:path";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { appTmpRoot, } from "../test-utils/tmp-root";
import { listCachedProjects, probeProject, syncProject, } from "./project-service";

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
  git(["add", "seed.txt", ".gitignore",], master,);
  git(["commit", "-m", "seed",], master,);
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
    expect(summary.rollup,).toEqual({ worktrees: 3, dirty: 1, unpushedCommits: 0, locked: 0, },);

    const byRef = new Map(summary.worktrees.map((w,) => [w.ref, w,] as const),);
    expect(byRef.get("master",)?.isMaster,).toBe(true,);
    expect(byRef.get("master",)?.branch,).toBe("main",);
    expect(byRef.get("master",)?.shaShort?.length,).toBe(12,);
    expect(byRef.get("feat-tree",)?.dirtyState,).toBe("clean",);
    expect(byRef.get("feat-sib",)?.dirtyState,).toBe("dirty",);
    expect(byRef.get("feat-sib",)?.dirtyFiles,).toBeGreaterThanOrEqual(1,);
    expect(byRef.get("feat-sib",)?.freshness,).toBe("live",);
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
    expect(cached[0]?.rollup.dirty,).toBe(1,);
  });
});
