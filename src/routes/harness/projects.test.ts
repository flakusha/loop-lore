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
import { AGENT_TOKEN_PREFIX, mintAgentToken, } from "../../agent/api/auth";
import type { AuthConfig, } from "../../config/schema/auth";
import { AgentTokenScope, } from "../../db/enums";
import { authenticateRequest, } from "../../middleware/auth/authenticate-request";
import { mintIntegrationToken, } from "../../middleware/auth/integration-token";
import { principalKind, type PrincipalKindLiteral, } from "../../middleware/principal-kind";
import { requireAuthGuard, } from "../../middleware/require-auth-guard";
import { clearProjectProbeCache, } from "../../projects/project-service";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertAgentTokens, insertIntegrationTokens, } from "../../test-utils/insert-helpers";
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

/** Hit a path with a method/body on a fresh mounted app. */
function hitWith(
  role: string | null,
  method: string,
  path: string,
  body?: unknown,
  kind?: PrincipalKindLiteral,
  userId?: string,
  credentialId?: string,
): Promise<Response> {
  return app(role, kind, userId, credentialId,).handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json", },
      body: body === undefined ? undefined : JSON.stringify(body,),
    },),
  );
}

/** The seeded project's registry id, as admin sees it. */
async function adminProjectId(): Promise<string> {
  const res = await hit("admin", "/api/v1/projects",);
  return ((await res.json()) as { projects: Array<{ id: string }> }).projects[0]!.id;
}

/** A second registered project no fixture principal is scoped into. */
async function ensureForeignProject(): Promise<string> {
  const id = "prj_foreign";
  await fixture.db
    .insertInto("projects",)
    .values({
      id,
      root: join(projectRoot, "foreign-master",),
      common_dir: join(projectRoot, "foreign-master", ".git",),
      display_name: "Foreign",
    },)
    .onConflict((oc,) => oc.column("id",).doNothing())
    .execute();

  await fixture.db
    .insertInto("project_worktrees",)
    .values({
      id: `wt-${id}`,
      project_id: id,
      rel_path: "foreign-master",
      abs_path: join(projectRoot, "foreign-master",),
    },)
    .onConflict((oc,) => oc.column("id",).doNothing())
    .execute();

  return id;
}

/** Backdate one enrolment row past the 300 s stale threshold. */
async function backdateEnrolment(instanceId: string, projectId: string,): Promise<string> {
  const stamp = new Date(Date.now() - 600_000,).toISOString();
  await fixture.db.updateTable("instance_projects",)
    .set({ last_heartbeat_at: stamp, },)
    .where("instance_id", "=", instanceId,)
    .where("project_id", "=", projectId,)
    .execute();

  return stamp;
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

  it("granted user sees only the granted worktree; rollup visible-only; sibling 404s", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const id = ((await first.json()) as { projects: Array<{ id: string }> }).projects[0]!.id;

    const list = await hit("member", "/api/v1/projects", "user", "u-granted",);
    const body = await list.json() as {
      projects: Array<{ worktrees: Array<{ ref: string }>; rollup: { worktrees: number } }>;
    };

    expect(body.projects,).toHaveLength(1,);
    expect(body.projects[0]?.worktrees.map((w,) => w.ref),).toEqual(["feat-sib",],);
    expect(body.projects[0]?.rollup.worktrees,).toBe(1,);

    const bare = await hit("member", `/api/v1/projects/${id}`, "user", "u-granted",);
    const bareBody = await bare.json() as { rollup: { worktrees: number } };
    expect(bareBody.rollup.worktrees,).toBe(1,);

    const wts = await hit("member", `/api/v1/projects/${id}/worktrees`, "user", "u-granted",);
    const wtBody = await wts.json() as { worktrees: Array<{ ref: string }> };
    expect(wtBody.worktrees.map((w,) => w.ref),).toEqual(["feat-sib",],);
    expect((await hit("member", `/api/v1/projects/${id}/worktrees/feat-sib`, "user", "u-granted",)).status,).toBe(200,);
    expect((await hit("member", `/api/v1/projects/${id}/worktrees/master`, "user", "u-granted",)).status,).toBe(404,);

    // Cache-mutation safety: the scoped reads above must not shrink admin.
    const adminList = await hit("admin", "/api/v1/projects",);
    const adminBody = await adminList.json() as { projects: Array<{ worktrees: Array<{ ref: string }> }> };
    expect(adminBody.projects[0]?.worktrees.map((w,) => w.ref),).toContain("master",);
    expect(adminBody.projects[0]?.worktrees,).toHaveLength(2,);
  });

  it("granted user cache-tier list (probe fails) filters identically", async () => {
    await hit("admin", "/api/v1/projects",);
    clearProjectProbeCache();
    const hidden = join(master, ".git.hidden3",);
    await rename(join(master, ".git",), hidden,);
    try {
      const res = await hit("member", "/api/v1/projects", "user", "u-granted",);
      expect(res.status,).toBe(200,);
      const body = await res.json() as {
        projects: Array<{ freshness: string; worktrees: Array<{ ref: string }>; rollup: { worktrees: number } }>;
      };

      expect(body.projects[0]?.freshness,).toBe("cached",);
      expect(body.projects[0]?.worktrees.map((w,) => w.ref),).toEqual(["feat-sib",],);
      expect(body.projects[0]?.rollup.worktrees,).toBe(1,);
    } finally {
      await rename(hidden, join(master, ".git",),);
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

describe("projectRoutes — D-5 instance enrolment (injected principals)", () => {
  it("admin enrol/heartbeat/list/revoke lifecycle, stale computed at read", async () => {
    const id = await adminProjectId();
    const instanceId = "inst-a:9001";

    const enrol = await hitWith("admin", "POST", `/api/v1/projects/${id}/enrol`, {
      instanceId,
      caps: ["chat", "rag",],
    },);

    expect(enrol.status,).toBe(200,);
    const enrolled = await enrol.json() as {
      instanceId: string;
      projectId: string;
      caps: string[];
      lastHeartbeatAt: string;
    };

    expect(enrolled.instanceId,).toBe(instanceId,);
    expect(enrolled.projectId,).toBe(id,);
    expect(enrolled.caps,).toEqual(["chat", "rag",],);
    expect(Number.isNaN(Date.parse(enrolled.lastHeartbeatAt,),),).toBe(false,);

    const backdated = await backdateEnrolment(instanceId, id,);
    const beat = await hitWith("admin", "POST", `/api/v1/projects/${id}/heartbeat`, { instanceId, },);
    expect(beat.status,).toBe(200,);
    const touched = await beat.json() as { instanceId: string; projectId: string; lastHeartbeatAt: string };
    expect(touched.lastHeartbeatAt > backdated,).toBe(true,);

    const list = await hit("admin", `/api/v1/projects/${id}/instances`,);
    expect(list.status,).toBe(200,);
    const listed = (await list.json()) as {
      instances: Array<{ instanceId: string; caps: string[]; lastHeartbeatAt: string; stale: boolean }>;
    };

    expect(listed.instances,).toHaveLength(1,);
    expect(listed.instances[0]?.stale,).toBe(false,);

    await backdateEnrolment(instanceId, id,);
    const staleList = await hit("admin", `/api/v1/projects/${id}/instances`,);
    const staleBody = (await staleList.json()) as { instances: Array<{ stale: boolean }> };
    expect(staleBody.instances[0]?.stale,).toBe(true,);

    const revoke = await hitWith(
      "admin",
      "DELETE",
      `/api/v1/projects/${id}/enrol?instanceId=${encodeURIComponent(instanceId,)}`,
    );

    expect(revoke.status,).toBe(200,);
    expect(await revoke.json() as Record<string, unknown>,).toEqual(expect.objectContaining({
      instanceId,
      projectId: id,
      revoked: true,
    },),);

    const after = await hit("admin", `/api/v1/projects/${id}/instances`,);
    expect(((await after.json()) as { instances: unknown[] }).instances,).toEqual([],);
    expect((await hitWith("admin", "POST", `/api/v1/projects/${id}/heartbeat`, { instanceId, },)).status,).toBe(404,);
    expect(
      (await hitWith(
        "admin",
        "DELETE",
        `/api/v1/projects/${id}/enrol?instanceId=${encodeURIComponent(instanceId,)}`,
      )).status,
    ).toBe(404,);
  });

  it("admin: unknown project 404s (no auto-register); bad instanceId/caps 422", async () => {
    const id = await adminProjectId();
    expect(
      (await hitWith("admin", "POST", "/api/v1/projects/prj_missing/enrol", {
        instanceId: "inst-x:1",
      },)).status,
    ).toBe(404,);

    expect((await hitWith("admin", "POST", `/api/v1/projects/${id}/enrol`, {},)).status,).toBe(422,);
    expect(
      (await hitWith("admin", "POST", `/api/v1/projects/${id}/enrol`, {
        instanceId: "x".repeat(257,),
      },)).status,
    ).toBe(422,);

    expect(
      (await hitWith("admin", "POST", `/api/v1/projects/${id}/enrol`, {
        instanceId: "inst-x:1",
        caps: Array.from({ length: 33, }, () => "cap",),
      },)).status,
    ).toBe(422,);

    expect(
      (await hitWith("admin", "POST", `/api/v1/projects/${id}/enrol`, {
        instanceId: "inst-x:1",
        caps: ["x".repeat(129,),],
      },)).status,
    ).toBe(422,);

    expect((await hitWith("admin", "POST", `/api/v1/projects/${id}/heartbeat`, {},)).status,).toBe(422,);
  });

  it("granted user reads instances in-scope but enrol/heartbeat/revoke are 403", async () => {
    const id = await adminProjectId();
    const foreign = await ensureForeignProject();
    expect(
      (await hitWith("admin", "POST", `/api/v1/projects/${id}/enrol`, {
        instanceId: "inst-u:1",
      },)).status,
    ).toBe(200,);

    const list = await hit("member", `/api/v1/projects/${id}/instances`, "user", "u-granted",);
    expect(list.status,).toBe(200,);
    expect(((await list.json()) as { instances: Array<{ instanceId: string }> }).instances.map((i,) => i.instanceId),)
      .toContain("inst-u:1",);

    expect((await hit("member", `/api/v1/projects/${foreign}/instances`, "user", "u-granted",)).status,).toBe(404,);
    expect(
      (await hitWith(
        "member",
        "POST",
        `/api/v1/projects/${id}/enrol`,
        {
          instanceId: "inst-u:2",
        },
        "user",
        "u-granted",
      )).status,
    ).toBe(403,);

    expect(
      (await hitWith(
        "member",
        "POST",
        `/api/v1/projects/${id}/heartbeat`,
        {
          instanceId: "inst-u:1",
        },
        "user",
        "u-granted",
      )).status,
    ).toBe(403,);

    expect(
      (await hitWith(
        "member",
        "POST",
        `/api/v1/projects/${id}/enrol`,
        {
          instanceId: "inst-u:2",
        },
        "user-worktree",
        "u-granted",
      )).status,
    ).toBe(403,);

    expect(
      (await hitWith(
        "member",
        "DELETE",
        `/api/v1/projects/${id}/enrol?instanceId=${encodeURIComponent("inst-u:1",)}`,
        undefined,
        "user",
        "u-granted",
      )).status,
    ).toBe(403,);

    // No resolved principal kind: the existing guard chain pins 403.
    expect(
      (await hitWith("member", "POST", `/api/v1/projects/${id}/enrol`, {
        instanceId: "inst-u:3",
      },)).status,
    ).toBe(403,);
  });

  it("external-agent enrols only its own-scope project; foreign reads 404", async () => {
    const id = await adminProjectId();
    const foreign = await ensureForeignProject();
    const cred = "agent-token-1";

    expect(
      (await hitWith(
        "member",
        "POST",
        `/api/v1/projects/${id}/enrol`,
        {
          instanceId: "inst-ea:1",
        },
        "external-agent",
        "u1",
        cred,
      )).status,
    ).toBe(200,);

    expect(
      (await hitWith(
        "member",
        "POST",
        `/api/v1/projects/${foreign}/enrol`,
        {
          instanceId: "inst-ea:1",
        },
        "external-agent",
        "u1",
        cred,
      )).status,
    ).toBe(404,);

    expect((await hit("member", `/api/v1/projects/${id}/instances`, "external-agent", "u1", cred,)).status,).toBe(200,);
    expect((await hit("member", `/api/v1/projects/${foreign}/instances`, "external-agent", "u1", cred,)).status,).toBe(
      404,
    );

    expect(
      (await hitWith(
        "member",
        "POST",
        `/api/v1/projects/${foreign}/heartbeat`,
        {
          instanceId: "inst-ea:1",
        },
        "external-agent",
        "u1",
        cred,
      )).status,
    ).toBe(404,);

    expect(
      (await hitWith(
        "member",
        "POST",
        `/api/v1/projects/${id}/heartbeat`,
        {
          instanceId: "inst-ea:missing",
        },
        "external-agent",
        "u1",
        cred,
      )).status,
    ).toBe(404,);
  });
});

/**
 * Real-bridge end-to-end: the app wired like prod (real `authenticateRequest`
 * derive + real `requireAuthGuard`), so a presented `llra_` bearer exercises
 * the bridge seam instead of the injected-derive fixture above. The seeded
 * owner token's rsi row points at the `feat-sib` worktree; every other
 * credential gets the empty scope or a 401.
 */
const BRIDGE_CONFIG = {
  required: true,
  registrationOpen: false,
  sessionTimeoutHours: 24,
  maxSessionsPerUser: 5,
  demoUsername: "demo",
  demoAutoSetup: false,
  jwtSecret: "test-secret-must-be-at-least-32-chars-long-aaaa",
  legacyOpaqueTokenFallback: false,
} as const satisfies AuthConfig;

/** App wired with the REAL auth chain (bridge seam included) + the guard. */
function bridgedApp(): Elysia {
  const built = new Elysia({},)
    .derive(async ({ request, },) => {
      const result = await authenticateRequest({
        request,
        database: fixture.db,
        authConfig: BRIDGE_CONFIG,
      },);

      if (result instanceof Response) {
        return {
          userId: null,
          userRole: null,
          principalKind: principalKind("user",),
          credentialId: null,
          credentialName: null,
          credentialScope: null,
        };
      }

      const rc = result.context;
      return {
        userId: rc.userId,
        userRole: rc.userRole,
        principalKind: rc.principalKind,
        credentialId: rc.credentialId,
        credentialName: rc.credentialName,
        credentialScope: rc.credentialScope,
      };
    },)
    .onBeforeHandle(requireAuthGuard,)
    // A general-API route: the bridge must never mint a principal for it.
    .get("/api/v1/chats", () => new Response("general api",),)
    .use(projectRoutes({ database: fixture.db, repoRoot: master, },),);

  return built as unknown as Elysia;
}

/** Hit the bridged app, optionally bearing a raw token. */
function bridgedHit(path: string, raw?: string, method = "GET", body?: unknown,): Promise<Response> {
  return bridgedApp().handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        ...(raw === undefined ? {} : { authorization: `Bearer ${raw}`, }),
        ...(body === undefined ? {} : { "content-type": "application/json", }),
      },
      body: body === undefined ? undefined : JSON.stringify(body,),
    },),
  );
}

describe("projectRoutes — llra_ agent-token bridge (real auth chain)", () => {
  let ownerRaw = "";
  let secondRaw = "";
  let strangerRaw = "";
  let revokedRaw = "";
  let expiredRaw = "";
  let llriRaw = "";

  beforeAll(async () => {
    // The shared fixture already owns the feat-sib path (path is UNIQUE on
    // rsi_agent_worktrees, and the D-3 injected-derive test keys on this
    // token id) — retarget its stored hash at the real minted bearer.
    const owner = mintAgentToken();
    await fixture.db.updateTable("agent_tokens",)
      .set({ token_hash: owner.hash, expires_at: owner.expiresAt, },)
      .where("id", "=", "agent-token-1",)
      .execute();

    ownerRaw = owner.raw;

    const stranger = mintAgentToken();
    await insertAgentTokens(fixture.db, stranger.hash, AgentTokenScope.Worktree, {
      expires_at: stranger.expiresAt,
    },);

    strangerRaw = stranger.raw;

    // Second credential scoped onto the same project: its rsi row path is
    // unique (peer/feat-sib) but the basename matches the project's
    // feat-sib worktree, so project scope resolves identically.
    const second = mintAgentToken();
    const secondId = await insertAgentTokens(fixture.db, second.hash, AgentTokenScope.Worktree, {
      id: "agent-token-2",
      expires_at: second.expiresAt,
    },);

    secondRaw = second.raw;
    await fixture.db.insertInto("rsi_agent_worktrees",).values({
      id: randomUUID(),
      token_id: secondId,
      branch: "feat-sib",
      path: join(projectRoot, "peer", "feat-sib",),
    },).execute();

    const revoked = mintAgentToken();
    await insertAgentTokens(fixture.db, revoked.hash, AgentTokenScope.Worktree, {
      revoked_at: new Date().toISOString(),
      expires_at: revoked.expiresAt,
    },);

    revokedRaw = revoked.raw;

    const expired = mintAgentToken();
    await insertAgentTokens(fixture.db, expired.hash, AgentTokenScope.Worktree, {
      expires_at: "2000-01-01T00:00:00.000Z",
    },);

    expiredRaw = expired.raw;

    const llri = mintIntegrationToken();
    await insertIntegrationTokens(fixture.db, "bridge-llri", llri.hash, "read", "u-grantor", {
      expires_at: llri.expiresAt,
    },);

    llriRaw = llri.raw;
  },);

  it("a valid llra_ token sees its own project on list, detail and worktree routes", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const id = ((await first.json()) as { projects: Array<{ id: string }> }).projects[0]!.id;

    const list = await bridgedHit("/api/v1/projects", ownerRaw,);
    expect(list.status,).toBe(200,);
    expect(((await list.json()) as { projects: Array<{ id: string }> }).projects.map((p,) => p.id),).toEqual([id,],);

    expect((await bridgedHit(`/api/v1/projects/${id}`, ownerRaw,)).status,).toBe(200,);
    expect((await bridgedHit(`/api/v1/projects/${id}/worktrees`, ownerRaw,)).status,).toBe(200,);
    expect((await bridgedHit(`/api/v1/projects/${id}/worktrees/feat-sib`, ownerRaw,)).status,).toBe(200,);
    expect((await bridgedHit(`/api/v1/projects/${id}/worktrees/master`, ownerRaw,)).status,).toBe(404,);

    const ownedList = await bridgedHit("/api/v1/projects", ownerRaw,);
    const ownedBody = await ownedList.json() as {
      projects: Array<{ worktrees: Array<{ ref: string }>; rollup: { worktrees: number } }>;
    };

    expect(ownedBody.projects[0]?.worktrees.map((w,) => w.ref),).toEqual(["feat-sib",],);
    expect(ownedBody.projects[0]?.rollup.worktrees,).toBe(1,);
    const ownedBare = await bridgedHit(`/api/v1/projects/${id}`, ownerRaw,);
    expect(((await ownedBare.json()) as { rollup: { worktrees: number } }).rollup.worktrees,).toBe(1,);
    // Worktree-granular scope: only the owned feat-sib worktree is
    // embedded (master sibling filtered out, rollup recomputed);
    // the empty-scope stranger test below pins the 404 side.
  });

  it("a valid llra_ token with no rsi rows gets the empty scope (other project 404s)", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const id = ((await first.json()) as { projects: Array<{ id: string }> }).projects[0]!.id;

    const list = await bridgedHit("/api/v1/projects", strangerRaw,);
    expect(list.status,).toBe(200,);
    expect(((await list.json()) as { projects: unknown[] }).projects,).toEqual([],);
    expect((await bridgedHit(`/api/v1/projects/${id}`, strangerRaw,)).status,).toBe(404,);
    expect((await bridgedHit(`/api/v1/projects/${id}/worktrees`, strangerRaw,)).status,).toBe(404,);
  });

  it("revoked, expired and bogus llra_ tokens are rejected; anon stays 401", async () => {
    for (const raw of [revokedRaw, expiredRaw, `${AGENT_TOKEN_PREFIX}deadbeef`,]) {
      expect((await bridgedHit("/api/v1/projects", raw,)).status,).toBe(401,);
    }

    expect((await bridgedHit("/api/v1/projects",)).status,).toBe(401,);
  });

  it("an llri_ token still resolves with the empty scope (deliberately not bridged)", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const id = ((await first.json()) as { projects: Array<{ id: string }> }).projects[0]!.id;

    const list = await bridgedHit("/api/v1/projects", llriRaw,);
    expect(list.status,).toBe(200,);
    expect(((await list.json()) as { projects: unknown[] }).projects,).toEqual([],);
    expect((await bridgedHit(`/api/v1/projects/${id}`, llriRaw,)).status,).toBe(404,);
  });

  it("an llra_ token on a non-project path is unaffected (never reaches a handler)", async () => {
    expect((await bridgedHit("/api/v1/chats", ownerRaw,)).status,).toBe(401,);
  });

  it("external-agent reads strip commonDir (null); admin and granted users retain it", async () => {
    const first = await hit("admin", "/api/v1/projects",);
    const adminBody = await first.json() as { projects: Array<{ id: string; commonDir: string | null }> };
    const id = adminBody.projects[0]!.id;
    const realCommonDir = adminBody.projects[0]!.commonDir;
    expect(realCommonDir,).not.toBeNull();

    const list = await bridgedHit("/api/v1/projects", ownerRaw,);
    expect(((await list.json()) as { projects: Array<{ commonDir: unknown }> }).projects[0]?.commonDir,).toBeNull();

    const bare = await bridgedHit(`/api/v1/projects/${id}`, ownerRaw,);
    expect(((await bare.json()) as { commonDir: unknown }).commonDir,).toBeNull();

    const worktrees = await bridgedHit(`/api/v1/projects/${id}/worktrees`, ownerRaw,);
    expect(((await worktrees.json()) as { commonDir: unknown }).commonDir,).toBeNull();

    const single = await bridgedHit(`/api/v1/projects/${id}/worktrees/feat-sib`, ownerRaw,);
    expect(single.status,).toBe(200,);
    expect(await single.json() as Record<string, unknown>,).not.toHaveProperty("commonDir",);

    // Granted user (non-external kind) retains the real value.
    const granted = await hit("member", "/api/v1/projects", "user", "u-granted",);
    expect(((await granted.json()) as { projects: Array<{ commonDir: unknown }> }).projects[0]?.commonDir,)
      .toBe(realCommonDir,);

    // Cache safety: admin reads after the stripped reads are unchanged.
    const adminAfter = await hit("admin", `/api/v1/projects/${id}`,);
    expect(((await adminAfter.json()) as { commonDir: unknown }).commonDir,).toBe(realCommonDir,);
    const adminList = await hit("admin", "/api/v1/projects",);
    expect(((await adminList.json()) as { projects: Array<{ commonDir: unknown }> }).projects[0]?.commonDir,)
      .toBe(realCommonDir,);
  });

  it("llra_ enrol/heartbeat/list/revoke on its own project (bridge engages on writes)", async () => {
    const id = await adminProjectId();
    const instanceId = "inst-bridge:1";

    const enrol = await bridgedHit(`/api/v1/projects/${id}/enrol`, ownerRaw, "POST", {
      instanceId,
      caps: ["chat",],
    },);

    expect(enrol.status,).toBe(200,);
    expect(((await enrol.json()) as { instanceId: string; projectId: string }).instanceId,).toBe(instanceId,);

    const backdated = await backdateEnrolment(instanceId, id,);
    const beat = await bridgedHit(`/api/v1/projects/${id}/heartbeat`, ownerRaw, "POST", { instanceId, },);
    expect(beat.status,).toBe(200,);
    expect(((await beat.json()) as { lastHeartbeatAt: string }).lastHeartbeatAt > backdated,).toBe(true,);

    const list = await bridgedHit(`/api/v1/projects/${id}/instances`, ownerRaw,);
    expect(list.status,).toBe(200,);
    const listed = (await list.json()) as { instances: Array<{ instanceId: string; stale: boolean }> };
    expect(listed.instances.map((i,) => i.instanceId),).toContain(instanceId,);
    expect(listed.instances.find((i,) => i.instanceId === instanceId)?.stale,).toBe(false,);

    await backdateEnrolment(instanceId, id,);
    const staleList = await bridgedHit(`/api/v1/projects/${id}/instances`, ownerRaw,);
    const staleBody = (await staleList.json()) as { instances: Array<{ instanceId: string; stale: boolean }> };
    expect(staleBody.instances.find((i,) => i.instanceId === instanceId)?.stale,).toBe(true,);

    const revoke = await bridgedHit(
      `/api/v1/projects/${id}/enrol?instanceId=${encodeURIComponent(instanceId,)}`,
      ownerRaw,
      "DELETE",
    );

    expect(revoke.status,).toBe(200,);

    const after = await bridgedHit(`/api/v1/projects/${id}/instances`, ownerRaw,);
    expect(((await after.json()) as { instances: Array<{ instanceId: string }> }).instances.map((i,) => i.instanceId),)
      .not.toContain(instanceId,);
  });

  it("credential binding: A enrols, B enrol 409 / heartbeat+revoke 404, A lifecycle, B enrols after revoke", async () => {
    const id = await adminProjectId();
    const instanceId = "inst-cred:1";
    const enrolUrl = `/api/v1/projects/${id}/enrol`;

    const enrol = await bridgedHit(enrolUrl, ownerRaw, "POST", { instanceId, caps: ["chat",], },);
    expect(enrol.status,).toBe(200,);
    const enrolled = await enrol.json() as Record<string, unknown>;
    expect(enrolled,).not.toHaveProperty("credentialId",);
    expect(enrolled,).not.toHaveProperty("credential_id",);

    const conflict = await bridgedHit(enrolUrl, secondRaw, "POST", { instanceId, },);
    expect(conflict.status,).toBe(409,);
    expect(((await conflict.json()) as { code?: string }).code,).toBe("CONFLICT",);

    expect((await bridgedHit(`/api/v1/projects/${id}/heartbeat`, secondRaw, "POST", { instanceId, },)).status,).toBe(
      404,
    );

    expect(
      (await bridgedHit(`${enrolUrl}?instanceId=${encodeURIComponent(instanceId,)}`, secondRaw, "DELETE",)).status,
    ).toBe(404,);

    expect((await bridgedHit(`/api/v1/projects/${id}/heartbeat`, ownerRaw, "POST", { instanceId, },)).status,).toBe(
      200,
    );

    expect(
      (await bridgedHit(`${enrolUrl}?instanceId=${encodeURIComponent(instanceId,)}`, ownerRaw, "DELETE",)).status,
    ).toBe(200,);

    expect((await bridgedHit(enrolUrl, secondRaw, "POST", { instanceId, },)).status,).toBe(200,);
    expect(
      (await bridgedHit(`${enrolUrl}?instanceId=${encodeURIComponent(instanceId,)}`, secondRaw, "DELETE",)).status,
    ).toBe(200,);
  });

  it("credential binding: admin enrol over A-owned row rebinds to NULL, B may then heartbeat", async () => {
    const id = await adminProjectId();
    const instanceId = "inst-cred:admin";

    expect((await bridgedHit(`/api/v1/projects/${id}/enrol`, ownerRaw, "POST", { instanceId, },)).status,).toBe(200,);
    expect(
      (await hitWith("admin", "POST", `/api/v1/projects/${id}/enrol`, { instanceId, caps: ["rag",], },)).status,
    ).toBe(200,);

    // Rebound to NULL (admin carries no credential): project-scope rule only.
    expect((await bridgedHit(`/api/v1/projects/${id}/heartbeat`, secondRaw, "POST", { instanceId, },)).status,).toBe(
      200,
    );

    expect(
      (await bridgedHit(
        `/api/v1/projects/${id}/enrol?instanceId=${encodeURIComponent(instanceId,)}`,
        secondRaw,
        "DELETE",
      )).status,
    ).toBe(200,);
  });

  it("credential binding: same credential enrols two instances, heartbeat each 200", async () => {
    const id = await adminProjectId();

    for (const instanceId of ["inst-cred:x", "inst-cred:y",]) {
      expect((await bridgedHit(`/api/v1/projects/${id}/enrol`, ownerRaw, "POST", { instanceId, },)).status,).toBe(200,);
      expect((await bridgedHit(`/api/v1/projects/${id}/heartbeat`, ownerRaw, "POST", { instanceId, },)).status,).toBe(
        200,
      );
    }

    for (const instanceId of ["inst-cred:x", "inst-cred:y",]) {
      expect(
        (await bridgedHit(
          `/api/v1/projects/${id}/enrol?instanceId=${encodeURIComponent(instanceId,)}`,
          ownerRaw,
          "DELETE",
        )).status,
      ).toBe(200,);
    }
  });

  it("llra_ out-of-scope enrol/heartbeat/instances 404; unknown instance 404", async () => {
    const id = await adminProjectId();
    const foreign = await ensureForeignProject();

    expect(
      (await bridgedHit(`/api/v1/projects/${foreign}/enrol`, ownerRaw, "POST", {
        instanceId: "inst-bridge:2",
      },)).status,
    ).toBe(404,);

    expect((await bridgedHit(`/api/v1/projects/${foreign}/instances`, ownerRaw,)).status,).toBe(404,);
    expect(
      (await bridgedHit(`/api/v1/projects/${id}/enrol`, strangerRaw, "POST", {
        instanceId: "inst-bridge:3",
      },)).status,
    ).toBe(404,);

    expect(
      (await bridgedHit(`/api/v1/projects/${id}/heartbeat`, ownerRaw, "POST", {
        instanceId: "inst-bridge:missing",
      },)).status,
    ).toBe(404,);
  });

  it("llri_ enrol/instances resolve to the empty scope (404); anon and bogus llra_ stay 401", async () => {
    const id = await adminProjectId();

    expect(
      (await bridgedHit(`/api/v1/projects/${id}/enrol`, llriRaw, "POST", {
        instanceId: "inst-llri:1",
      },)).status,
    ).toBe(404,);

    expect((await bridgedHit(`/api/v1/projects/${id}/instances`, llriRaw,)).status,).toBe(404,);
    expect(
      (await bridgedHit(`/api/v1/projects/${id}/heartbeat`, llriRaw, "POST", {
        instanceId: "inst-llri:1",
      },)).status,
    ).toBe(404,);

    expect(
      (await bridgedHit(`/api/v1/projects/${id}/enrol`, undefined, "POST", {
        instanceId: "inst-anon:1",
      },)).status,
    ).toBe(401,);

    expect(
      (await bridgedHit(`/api/v1/projects/${id}/enrol`, `${AGENT_TOKEN_PREFIX}deadbeef`, "POST", {
        instanceId: "inst-bogus:1",
      },)).status,
    ).toBe(401,);
  });
});

/**
 * announce-on-register (scoped-projects P1 follow-up): a project newly
 * created by the list sync enrols this instance immediately; re-syncs of
 * existing projects must not rewrite enrolment. Runs last: it deletes and
 * re-creates the shared master registry row.
 */
describe("projectRoutes — announce-on-register", () => {
  const selfId = "127.0.0.1:4010";

  /** Admin app whose announce identity resolves to `identity` (or none). */
  function announceApp(identity: { instanceId: string; caps: string[] } | undefined,): Elysia {
    const built = new Elysia({},)
      .derive(() => ({ userId: "u1", userRole: "admin", principalKind: undefined, credentialId: null, }))
      .use(projectRoutes({
        database: fixture.db,
        repoRoot: master,
        resolveSelfAnnounceIdentity: () => identity,
      },),);

    return built as unknown as Elysia;
  }

  /** Hit a path on the announce-wired admin app. */
  function announceHit(
    identity: { instanceId: string; caps: string[] } | undefined,
    path = "/api/v1/projects",
  ): Promise<Response> {
    return announceApp(identity,).handle(new Request(`http://localhost${path}`,),);
  }

  /** Remove the master project from the registry so the next list sync re-creates it. */
  async function unregisterMaster(id: string,): Promise<void> {
    await fixture.db.deleteFrom("instance_projects",).where("project_id", "=", id,).execute();
    await fixture.db.deleteFrom("project_worktrees",).where("project_id", "=", id,).execute();
    await fixture.db.deleteFrom("projects",).where("id", "=", id,).execute();
    clearProjectProbeCache();
  }

  /** Replace the canonical registry row with a stale-id row (same common_dir, no enrolment). */
  async function makeStaleRegistry(canonical: string, stale: string,): Promise<void> {
    const row = await fixture.db
      .selectFrom("projects",)
      .selectAll()
      .where("id", "=", canonical,)
      .executeTakeFirst();

    expect(row,).toBeDefined();
    await unregisterMaster(canonical,);
    await fixture.db
      .insertInto("projects",)
      .values({
        id: stale,
        root: row!.root,
        common_dir: row!.common_dir,
        display_name: row!.display_name,
        remote_hint: null,
        probed_at: row!.probed_at,
      },)
      .execute();

    await fixture.db
      .insertInto("project_worktrees",)
      .values({ id: `wt-${stale}`, project_id: stale, rel_path: "master", abs_path: master, },)
      .execute();

    clearProjectProbeCache();
  }

  /** Raw enrolment row for (instance, project), if any. */
  async function enrolmentRow(instanceId: string, projectId: string,) {
    return fixture.db
      .selectFrom("instance_projects",)
      .selectAll()
      .where("instance_id", "=", instanceId,)
      .where("project_id", "=", projectId,)
      .executeTakeFirst();
  }

  it("registering a NEW project enrols this instance (credential NULL, caps stored)", async () => {
    const id = await adminProjectId();
    await unregisterMaster(id,);

    const res = await announceHit({ instanceId: selfId, caps: ["chat",], },);
    expect(res.status,).toBe(200,);

    const raw = await fixture.db
      .selectFrom("instance_projects",)
      .selectAll()
      .where("instance_id", "=", selfId,)
      .where("project_id", "=", id,)
      .executeTakeFirst();

    expect(raw?.credential_id,).toBeNull();
    expect(JSON.parse(raw!.caps,) as string[],).toEqual(["chat",],);

    const listed = await announceHit(undefined, `/api/v1/projects/${id}/instances`,);
    const body = (await listed.json()) as { instances: unknown[] };
    expect(body.instances,).toHaveLength(1,);
  });

  it("re-syncing an existing project does not rewrite enrolment (credential binding preserved)", async () => {
    const id = await adminProjectId();
    const stamp = "2000-01-01T00:00:00.000Z";
    const bound = {
      instance_id: selfId,
      project_id: id,
      caps: JSON.stringify(["rag",],),
      last_heartbeat_at: stamp,
      credential_id: "cred-announce",
    };

    await fixture.db
      .insertInto("instance_projects",)
      .values(bound,)
      .onConflict((oc,) => oc.columns(["instance_id", "project_id",],).doUpdateSet(bound,))
      .execute();

    clearProjectProbeCache();

    const res = await announceHit({ instanceId: selfId, caps: ["chat",], },);
    expect(res.status,).toBe(200,);

    const raw = await fixture.db
      .selectFrom("instance_projects",)
      .selectAll()
      .where("instance_id", "=", selfId,)
      .where("project_id", "=", id,)
      .executeTakeFirst();

    expect(raw?.credential_id,).toBe("cred-announce",);
    expect(JSON.parse(raw!.caps,) as string[],).toEqual(["rag",],);
    expect(raw?.last_heartbeat_at,).toBe(stamp,);
  });

  it("detail read creating canonical id via rekey enrols it once; second read writes nothing", async () => {
    const canonical = await adminProjectId();
    const stale = "prj-stale-rekey";
    await makeStaleRegistry(canonical, stale,);

    const res = await announceHit({ instanceId: selfId, caps: ["chat",], }, `/api/v1/projects/${stale}`,);
    expect(res.status,).toBe(200,);

    const raw = await enrolmentRow(selfId, canonical,);
    expect(raw?.credential_id,).toBeNull();
    expect(JSON.parse(raw!.caps,) as string[],).toEqual(["chat",],);
    expect(
      await fixture.db.selectFrom("projects",).select("id",).where("id", "=", stale,).executeTakeFirst(),
    ).toBeUndefined();

    // Bind + backdate, then a second detail read must write nothing.
    const stamp = "2000-01-01T00:00:00.000Z";
    await fixture.db.updateTable("instance_projects",)
      .set({ credential_id: "cred-rekey", caps: JSON.stringify(["rag",],), last_heartbeat_at: stamp, },)
      .where("instance_id", "=", selfId,)
      .where("project_id", "=", canonical,)
      .execute();

    const again = await announceHit({ instanceId: selfId, caps: ["chat",], }, `/api/v1/projects/${canonical}`,);
    expect(again.status,).toBe(200,);
    const after = await enrolmentRow(selfId, canonical,);
    expect(after?.credential_id,).toBe("cred-rekey",);
    expect(JSON.parse(after!.caps,) as string[],).toEqual(["rag",],);
    expect(after?.last_heartbeat_at,).toBe(stamp,);
  });

  it("rekey detail read under LOOP_LORE_NO_SELF_ANNOUNCE=1 creates canonical row but no enrolment", async () => {
    const canonical = await adminProjectId();
    const stale = "prj-stale-rekey-optout";
    await makeStaleRegistry(canonical, stale,);
    const previous = process.env.LOOP_LORE_NO_SELF_ANNOUNCE;
    process.env.LOOP_LORE_NO_SELF_ANNOUNCE = "1";
    try {
      const res = await announceHit({ instanceId: selfId, caps: ["chat",], }, `/api/v1/projects/${stale}`,);
      expect(res.status,).toBe(200,);
    } finally {
      if (previous === undefined) { delete process.env.LOOP_LORE_NO_SELF_ANNOUNCE; }
      else { process.env.LOOP_LORE_NO_SELF_ANNOUNCE = previous; }
    }

    const project = await fixture.db.selectFrom("projects",).select("id",).where("id", "=", canonical,)
      .executeTakeFirst();

    expect(project?.id,).toBe(canonical,);
    expect(await enrolmentRow(selfId, canonical,),).toBeUndefined();
  });

  it("LOOP_LORE_NO_SELF_ANNOUNCE=1: registration succeeds, no enrolment", async () => {
    const id = await adminProjectId();
    await unregisterMaster(id,);
    const previous = process.env.LOOP_LORE_NO_SELF_ANNOUNCE;
    process.env.LOOP_LORE_NO_SELF_ANNOUNCE = "1";
    try {
      const res = await announceHit({ instanceId: selfId, caps: ["chat",], },);
      expect(res.status,).toBe(200,);
    } finally {
      if (previous === undefined) { delete process.env.LOOP_LORE_NO_SELF_ANNOUNCE; }
      else { process.env.LOOP_LORE_NO_SELF_ANNOUNCE = previous; }
    }

    const project = await fixture.db.selectFrom("projects",).select("id",).where("id", "=", id,).executeTakeFirst();
    expect(project?.id,).toBe(id,);
    expect(
      await fixture.db.selectFrom("instance_projects",).selectAll().where("instance_id", "=", selfId,).execute(),
    ).toEqual([],);
  });

  it("announce failure (invalid instance id) does not fail registration", async () => {
    const id = await adminProjectId();
    await unregisterMaster(id,);

    const res = await announceHit({ instanceId: "", caps: ["chat",], },);
    expect(res.status,).toBe(200,);

    const project = await fixture.db.selectFrom("projects",).select("id",).where("id", "=", id,).executeTakeFirst();
    expect(project?.id,).toBe(id,);
    expect(await fixture.db.selectFrom("instance_projects",).selectAll().execute(),).toEqual([],);
  });
});
