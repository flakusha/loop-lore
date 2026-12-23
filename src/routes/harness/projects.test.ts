// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for the project summary reads: the sub-plugin self-guards
 * (admin/internal-service see all; users see only projects containing
 * their granted worktree; external agents only their own agent worktrees;
 * callers with no resolved principal kind keep the 403, independent of
 * the parent harness blanket guard), and an admin gets the
 * LIVE-tier local project plus its worktrees.
 *
 * Resource contract (parallel-safe): unique mkdtemp git fixture under the
 * repo scratch dir, own test DB, everything removed in afterAll.
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { Elysia, } from "elysia";
import { execFileSync, } from "node:child_process";
import { randomUUID, } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, writeFile, } from "node:fs/promises";
import { join, } from "node:path";
import { AgentTokenScope, } from "../../db/enums";
import { principalKind, type PrincipalKindLiteral, } from "../../middleware/principal-kind";
import { clearProjectProbeCache, } from "../../projects/project-service";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import { projectRoutes, } from "./projects";

let fixture: TestDb;
let projectRoot: string;
let master: string;

/** Mount the routes on a fresh app with a fixed role (+ optional principal kind). */
function app(
  role: string | null,
  kind?: PrincipalKindLiteral,
  userId = "u1",
  credentialId: string | null = null,
): Elysia {
  const built = new Elysia({},)
    .derive(() => ({
      userId,
      userRole: role,
      principalKind: kind === undefined ? undefined : principalKind(kind,),
      credentialId,
    }))
    .use(projectRoutes({ database: fixture.db, repoRoot: master, },),);

  return built as unknown as Elysia;
}

/** Hit a path on a fresh mounted app. */
function hit(
  role: string | null,
  path: string,
  kind?: PrincipalKindLiteral,
  userId?: string,
  credentialId?: string,
): Promise<Response> {
  return app(role, kind, userId, credentialId,).handle(new Request(`http://localhost${path}`,),);
}

/** All four project routes, addressed at an id admin would 404. */
const ALL_ROUTES = [
  "/api/v1/projects",
  "/api/v1/projects/prj_missing",
  "/api/v1/projects/prj_missing/worktrees",
  "/api/v1/projects/prj_missing/worktrees/feat-sib",
] as const;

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
  await writeFile(join(master, ".loop-lore-project",), "11111111-2222-4333-8444-555555555555\n",);
  git(["add", "seed.txt", ".loop-lore-project",],);
  git(["commit", "-m", "seed",],);
  git(["remote", "add", "cred", "https://user:SECRET_TOKEN@github.example/o/r.git?token=SECRET2",],);
  git(["worktree", "add", join(projectRoot, "feat-sib",), "-b", "feat-sib",],);
  for (const id of ["u-granted", "u-plain", "u-grantor",]) {
    await fixture.db.insertInto("users",).values({ id, username: `user-${id}`, display_name: "Test", },).execute();
  }

  await fixture.db.insertInto("user_worktree_grants",).values({
    id: randomUUID(),
    user_id: "u-granted",
    worktree_ref: "feat-sib",
    granted_by: "u-grantor",
  },).execute();

  await fixture.db.insertInto("agent_tokens",).values({
    id: "agent-token-1",
    token_hash: "hash-1",
    scope: AgentTokenScope.Worktree,
    expires_at: "2999-01-01T00:00:00.000Z",
  },).execute();

  await fixture.db.insertInto("rsi_agent_worktrees",).values({
    id: randomUUID(),
    token_id: "agent-token-1",
    branch: "feat-sib",
    path: join(projectRoot, "feat-sib",),
  },).execute();
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
  await rm(projectRoot, { recursive: true, force: true, },);
},);

describe("projectRoutes — admin.system self-guard", () => {
  it("refuses callers with no resolved principal kind on all four routes", async () => {
    for (const role of ["member", null,] as const) {
      for (const path of ALL_ROUTES) {
        const res = await hit(role, path,);
        expect(res.status,).toBe(403,);
      }
    }
  });

  it("serves all projects to internal-service principals", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const id = ((await first.json()) as { projects: Array<{ id: string }> }).projects[0]!.id;
    for (
      const path of [
        "/api/v1/projects",
        `/api/v1/projects/${id}`,
        `/api/v1/projects/${id}/worktrees`,
        `/api/v1/projects/${id}/worktrees/feat-sib`,
      ]
    ) {
      expect((await hit("member", path, "internal-service",)).status,).toBe(200,);
    }
  });

  it("serves granted users only their granted project; ungranted users get empty + 404-as-missing", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const id = ((await first.json()) as { projects: Array<{ id: string }> }).projects[0]!.id;
    for (const kind of ["user", "user-worktree",] as const) {
      const list = await hit("member", "/api/v1/projects", kind, "u-granted",);
      expect(list.status,).toBe(200,);
      const body = await list.json() as { projects: Array<{ id: string }> };
      expect(body.projects.map((p,) => p.id),).toEqual([id,],);
      expect((await hit("member", `/api/v1/projects/${id}/worktrees`, kind, "u-granted",)).status,).toBe(200,);

      const plainList = await hit("member", "/api/v1/projects", kind, "u-plain",);
      expect(((await plainList.json()) as { projects: unknown[] }).projects,).toEqual([],);
      for (
        const path of [
          `/api/v1/projects/${id}`,
          `/api/v1/projects/${id}/worktrees`,
          `/api/v1/projects/${id}/worktrees/feat-sib`,
        ]
      ) {
        const res = await hit("member", path, kind, "u-plain",);
        expect(res.status,).toBe(404,);
        const err = await res.json() as { code?: unknown; error?: unknown };
        expect(err.code,).toBe("NOT_FOUND",);
        expect(String(err.error,),).toContain("not found",);
      }
    }
  });

  it("serves external agents only their own agent worktrees", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const id = ((await first.json()) as { projects: Array<{ id: string }> }).projects[0]!.id;
    const ownList = await hit("member", "/api/v1/projects", "external-agent", "issuer-1", "agent-token-1",);
    expect(ownList.status,).toBe(200,);
    expect(((await ownList.json()) as { projects: Array<{ id: string }> }).projects.map((p,) => p.id),).toEqual([id,],);
    expect((await hit("member", `/api/v1/projects/${id}`, "external-agent", "issuer-1", "agent-token-1",)).status,)
      .toBe(200,);

    const otherList = await hit("member", "/api/v1/projects", "external-agent", "issuer-1", "no-such-token",);
    expect(((await otherList.json()) as { projects: unknown[] }).projects,).toEqual([],);
    expect(
      (await hit("member", `/api/v1/projects/${id}/worktrees`, "external-agent", "issuer-1", "no-such-token",)).status,
    ).toBe(404,);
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

    clearProjectProbeCache();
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
    clearProjectProbeCache();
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

  it("serves the bare project detail without worktrees, and 404s unknown ids", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const body = await first.json() as { projects: Array<{ id: string }> };
    const id = body.projects[0]!.id;
    const res = await hit("admin", `/api/v1/projects/${id}`,);
    expect(res.status,).toBe(200,);
    const detail = await res.json() as {
      id: string;
      worktrees?: unknown;
      rollup: { worktrees: number; lastActivityAt: string | null };
    };

    expect(detail.id,).toBe(id,);
    expect(detail.worktrees,).toBeUndefined();
    expect(detail.rollup.worktrees,).toBe(2,);
    expect(detail.rollup.lastActivityAt,).not.toBeNull();
    const missing = await hit("admin", "/api/v1/projects/prj_missing",);
    expect(missing.status,).toBe(404,);
  });

  it("serves one worktree by ref, 404s unknown ref and project", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const body = await first.json() as { projects: Array<{ id: string }> };
    const id = body.projects[0]!.id;
    const res = await hit("admin", `/api/v1/projects/${id}/worktrees/feat-sib`,);
    expect(res.status,).toBe(200,);
    const wt = await res.json() as { ref: string; branch: string | null };
    expect(wt.ref,).toBe("feat-sib",);
    expect(wt.branch,).toBe("feat-sib",);
    const missingRef = await hit("admin", `/api/v1/projects/${id}/worktrees/nope`,);
    expect(missingRef.status,).toBe(404,);
    const missingProject = await hit("admin", "/api/v1/projects/prj_missing/worktrees/feat-sib",);
    expect(missingProject.status,).toBe(404,);
  });

  it("?probe=1 bypasses the 5 s cache on list, worktrees and bare detail", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const body = await first.json() as { projects: Array<{ id: string }> };
    const id = body.projects[0]!.id;
    await writeFile(join(master, "seed.txt",), "dirty-probe\n",);
    try {
      const cachedRes = await hit("admin", `/api/v1/projects/${id}/worktrees`,);
      const cached = await cachedRes.json() as { worktrees: Array<{ ref: string; dirtyState: string }> };
      expect(cached.worktrees.find((w,) => w.ref === "master")?.dirtyState,).toBe("clean",);
      const forcedRes = await hit("admin", `/api/v1/projects/${id}/worktrees?probe=1`,);
      const forced = await forcedRes.json() as { worktrees: Array<{ ref: string; dirtyState: string }> };
      expect(forced.worktrees.find((w,) => w.ref === "master")?.dirtyState,).toBe("dirty",);
      const bareRes = await hit("admin", `/api/v1/projects/${id}?probe=1`,);
      const bare = await bareRes.json() as { rollup: { dirty: number } };
      expect(bare.rollup.dirty,).toBe(1,);
      const listRes = await hit("admin", "/api/v1/projects?probe=1",);
      const list = await listRes.json() as {
        projects: Array<{ worktrees: Array<{ ref: string; dirtyState: string }> }>;
      };

      expect(list.projects[0]?.worktrees.find((w,) => w.ref === "master")?.dirtyState,).toBe("dirty",);
    } finally {
      await writeFile(join(master, "seed.txt",), "seed\n",);
      clearProjectProbeCache();
    }
  });
});
