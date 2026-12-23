// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for the project summary reads: the sub-plugin self-guards
 * `admin.system` (member and anonymous roles are refused on both routes,
 * independent of the parent harness blanket guard), and an admin gets the
 * LIVE-tier local project plus its worktrees.
 *
 * Resource contract (parallel-safe): unique mkdtemp git fixture under the
 * repo scratch dir, own test DB, everything removed in afterAll.
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { Elysia, } from "elysia";
import { execFileSync, } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile, } from "node:fs/promises";
import { join, } from "node:path";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import { projectRoutes, } from "./projects";

let fixture: TestDb;
let projectRoot: string;
let master: string;

/** Mount the routes on a fresh app with a fixed role. */
function app(role: string | null,): Elysia {
  const built = new Elysia({},)
    .derive(() => ({ userId: "u1", userRole: role, }))
    .use(projectRoutes({ database: fixture.db, repoRoot: master, },),);

  return built as unknown as Elysia;
}

/** Hit a path on a fresh mounted app. */
function hit(role: string | null, path: string,): Promise<Response> {
  return app(role,).handle(new Request(`http://localhost${path}`,),);
}

beforeAll(async () => {
  fixture = await createTestDb();
  projectRoot = await mkdtemp(join(appTmpRoot("projects",), "routes-",),);
  master = join(projectRoot, "master",);
  execFileSync("git", ["init", "-b", "main", master,], { encoding: "utf8", },);
  const git = (args: string[],): void => {
    execFileSync("git", args, { cwd: master, encoding: "utf8", },);
  };

  git(["config", "user.email", "probe@example.invalid",],);
  git(["config", "user.name", "Probe",],);
  await writeFile(join(master, "seed.txt",), "seed\n",);
  git(["add", "seed.txt",],);
  git(["commit", "-m", "seed",],);
  git(["remote", "add", "cred", "https://user:SECRET_TOKEN@github.example/o/r.git?token=SECRET2",],);
  git(["worktree", "add", join(projectRoot, "feat-sib",), "-b", "feat-sib",],);
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
  await rm(projectRoot, { recursive: true, force: true, },);
},);

describe("projectRoutes — admin.system self-guard", () => {
  it("refuses member and anonymous callers on both routes", async () => {
    for (const role of ["member", null,] as const) {
      const list = await hit(role, "/api/v1/projects",);
      expect(list.status,).toBe(403,);
      const detail = await hit(role, "/api/v1/projects/prj_missing/worktrees",);
      expect(detail.status,).toBe(403,);
    }
  });

  it("serves the LIVE local project to an admin", async () => {
    const res = await hit("admin", "/api/v1/projects",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { projects: Array<{ id: string; freshness: string; worktrees: unknown[] }> };
    expect(body.projects,).toHaveLength(1,);
    expect(body.projects[0]?.freshness,).toBe("live",);
    expect(body.projects[0]?.worktrees,).toHaveLength(2,);

    const id = body.projects[0]!.id;
    const detail = await hit("admin", `/api/v1/projects/${id}/worktrees`,);
    expect(detail.status,).toBe(200,);
    const summary = await detail.json() as { id: string; freshness: string };
    expect(summary.id,).toBe(id,);
    expect(summary.freshness,).toBe("live",);
  });

  it("serves credential-redacted remotes and never leaks secrets on either route", async () => {
    const res = await hit("admin", "/api/v1/projects",);
    const text = await res.text();
    expect(text,).not.toContain("SECRET_TOKEN",);
    expect(text,).not.toContain("SECRET2",);
    const body = JSON.parse(text,) as {
      projects: Array<{ remotes: Array<{ name: string; fetchUrl: string | null; pushUrl: string | null }> }>;
    };

    expect(body.projects[0]?.remotes,).toEqual([{
      name: "cred",
      fetchUrl: "https://github.example/o/r.git",
      pushUrl: "https://github.example/o/r.git",
    },],);

    const id = (JSON.parse(text,) as { projects: Array<{ id: string }> }).projects[0]!.id;
    const detail = await hit("admin", `/api/v1/projects/${id}/worktrees`,);
    const detailText = await detail.text();
    expect(detailText,).not.toContain("SECRET_TOKEN",);
    expect(detailText,).not.toContain("SECRET2",);
  });

  it("404s an unknown project id (no existence detail beyond the id)", async () => {
    const res = await hit("admin", "/api/v1/projects/prj_missing/worktrees",);
    expect(res.status,).toBe(404,);
  });

  it("populates owner_lane from the fixture ledger, null without one", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const body = await first.json() as { projects: Array<{ id: string; identityKey: string }> };
    const project = body.projects[0]!;

    const treeDir = join(master, "tree",);
    await mkdir(treeDir, { recursive: true, },);
    const ledger = join(treeDir, ".ledger.jsonl",);
    await writeFile(ledger, `${JSON.stringify({ branch: "feat-sib", lane: "lane-http", },)}\n`,);
    try {
      const detail = await hit("admin", `/api/v1/projects/${project.id}/worktrees`,);
      expect(detail.status,).toBe(200,);
      const summary = await detail.json() as { worktrees: Array<{ ref: string; ownerLane: string | null }> };
      expect(summary.worktrees.find((w,) => w.ref === "feat-sib")?.ownerLane,).toBe("lane-http",);
    } finally {
      await rm(ledger, { force: true, },);
    }

    const bare = await hit("admin", `/api/v1/projects/${project.identityKey}/worktrees`,);
    expect(bare.status,).toBe(200,);
    const bareSummary = await bare.json() as { worktrees: Array<{ ownerLane: string | null }> };
    expect(bareSummary.worktrees.every((w,) => w.ownerLane === null),).toBe(true,);
  });

  it("serves cache-stale instead of 404 when probing fails but rows exist", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const body = await first.json() as { projects: Array<{ id: string }> };
    const id = body.projects[0]!.id;

    const hidden = join(master, ".git.hidden",);
    await rename(join(master, ".git",), hidden,);
    try {
      const res = await hit("admin", `/api/v1/projects/${id}/worktrees`,);
      expect(res.status,).toBe(200,);
      const summary = await res.json() as { freshness: string };
      expect(summary.freshness,).toBe("cache-stale",);
    } finally {
      await rename(hidden, join(master, ".git",),);
    }
  });

  it("falls back to cached projects on the list route when probing fails", async () => {
    await hit("admin", "/api/v1/projects",);
    const hidden = join(master, ".git.hidden2",);
    await rename(join(master, ".git",), hidden,);
    try {
      const res = await hit("admin", "/api/v1/projects",);
      expect(res.status,).toBe(200,);
      const body = await res.json() as { projects: Array<{ freshness: string; worktrees: unknown[] }> };
      expect(body.projects[0]?.freshness,).toBe("cached",);
      expect(body.projects[0]?.worktrees.length,).toBeGreaterThan(0,);
    } finally {
      await rename(hidden, join(master, ".git",),);
    }
  });
});
