// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * project-tools.test.ts — read-only project tools bound to a resolved
 * worktree root: live list/worktrees from the bound project only, scope
 * refusal for foreign projects, unbound/unscoped refusals otherwise.
 * Resource contract: unique mkdtemp git fixtures, own test DB, removed
 * in afterAll. No ports, no sleeps; the self-announce opt-out env is
 * restored in `finally` where a test sets it.
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { sql, } from "kysely";
import { execFileSync, } from "node:child_process";
import { mkdtemp, rm, writeFile, } from "node:fs/promises";
import { join, } from "node:path";
import type { ToolExecutionContext, } from "../plugins/types";
import { syncProject, } from "../projects/project-service";
import { startSelfAnnounce, } from "../projects/self-announce";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { appTmpRoot, } from "../test-utils/tmp-root";
import {
  createProjectTools,
  PROJECT_WORKTREES,
  PROJECTS_LIST,
  projectsListTool,
} from "./project-tools";
import { entryVisibleToRole, registryEntryFor, } from "./tool-registry";

let fixture: TestDb;
let roots: string[] = [];
let master: string;
let other: string;

/** Run `run` with a recorded boot identity; always stops (clears identity). */
async function withBootIdentity<T,>(
  instanceId: string,
  caps: string[],
  run: () => Promise<T>,
): Promise<T> {
  const handle = await startSelfAnnounce(fixture.db, { instanceId, caps, env: {}, },);
  expect(handle,).toBeDefined();
  try {
    return await run();
  } finally {
    handle!.stop();
  }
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

function ctx(): ToolExecutionContext {
  return { db: fixture.db, actorId: "actor-project-tools", chatId: "chat-project-tools", };
}

/** Build a one-commit repo and return its master path. */
async function buildRepo(label: string,): Promise<string> {
  const projectRoot = await mkdtemp(join(appTmpRoot("project-tools",), `${label}-`,),);
  roots.push(projectRoot,);
  const repo = join(projectRoot, "master",);
  execFileSync("git", ["init", "-b", "main", repo,], { encoding: "utf8", },);
  const git = (args: string[],): void => {
    execFileSync("git", args, { cwd: repo, encoding: "utf8", },);
  };

  git(["config", "user.email", "probe@example.invalid",],);
  git(["config", "user.name", "Probe",],);
  await writeFile(join(repo, "seed.txt",), "seed\n",);
  git(["add", "seed.txt",],);
  git(["commit", "-m", "seed",],);
  git(["remote", "add", "cred", "https://user:SECRET_TOKEN@github.example/o/r.git?token=SECRET2",],);
  git(["worktree", "add", join(projectRoot, "feat",), "-b", "feat",],);
  return repo;
}

beforeAll(async () => {
  fixture = await createTestDb();
  master = await buildRepo("bound",);
  other = await buildRepo("other",);
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
  for (const root of roots) { await rm(root, { recursive: true, force: true, },); }
},);

describe("project tools — bound root", () => {
  it("lists the bound project and its worktrees with a stable id", async () => {
    const [list, worktrees,] = createProjectTools(master,);
    expect(list.name,).toBe(PROJECTS_LIST,);
    expect(worktrees.name,).toBe(PROJECT_WORKTREES,);

    const listed = await list.handler({}, ctx(),);
    expect(listed.isError,).not.toBe(true,);
    const body = JSON.parse(listed.content,) as {
      projects: Array<
        {
          id: string;
          worktrees: unknown[];
          remotes: Array<{ name: string; fetchUrl: string | null; pushUrl: string | null }>;
        }
      >;
    };

    // Bound-root confinement is worktree-granular: only the bound
    // master worktree is serialized, its feat sibling filtered out.
    expect(body.projects[0]?.worktrees,).toHaveLength(1,);
    expect((body.projects[0]?.worktrees as Array<{ ref: string }> | undefined)?.map((w,) => w.ref),).toEqual([
      "master",
    ],);

    expect(body.projects[0]?.remotes,).toEqual([{
      name: "cred",
      fetchUrl: "https://github.example/o/r.git",
      pushUrl: "https://github.example/o/r.git",
    },],);

    expect(listed.content,).not.toContain("SECRET_TOKEN",);
    expect(listed.content,).not.toContain("SECRET2",);

    const detail = await worktrees.handler({ projectId: body.projects[0]!.id, }, ctx(),);
    expect(detail.isError,).not.toBe(true,);
    const summary = JSON.parse(detail.content,) as {
      id: string;
      worktrees: Array<{ ref: string }>;
      rollup: { worktrees: number };
    };

    expect(summary.id,).toBe(body.projects[0]!.id,);
    expect(summary.worktrees.map((w,) => w.ref),).toEqual(["master",],);
    expect(summary.rollup.worktrees,).toBe(1,);
    expect(detail.content,).not.toContain("SECRET_TOKEN",);
    expect(detail.content,).not.toContain("SECRET2",);
  });

  it("refuses unknown ids, missing ids, and foreign projects", async () => {
    const [, worktrees,] = createProjectTools(master,);
    const missing = await worktrees.handler({ projectId: "prj_missing", }, ctx(),);
    expect(missing.content,).toContain("project_not_found",);

    const noId = await worktrees.handler({}, ctx(),);
    expect(noId.content,).toContain("project_id_required",);

    const foreign = await syncProject(fixture.db, other,);
    const refused = await worktrees.handler({ projectId: foreign.id, }, ctx(),);
    expect(refused.isError,).toBe(true,);
    expect(refused.content,).toContain("scope_refused",);
  });

  it("refuses unbound and unscoped execution", async () => {
    const [list,] = createProjectTools(master,);
    const noCtx = await list.handler({},);
    expect(noCtx.content,).toContain("projects_unbound",);
    const unscoped = await projectsListTool.handler({}, ctx(),);
    expect(unscoped.content,).toContain("projects_unscoped",);
  });

  it("announces a project newly created via projects_list to the boot identity", async () => {
    const repo = await buildRepo("toolnew",);
    await withBootIdentity("tool-inst:new", ["chat",], async () => {
      const [list,] = createProjectTools(repo,);
      const listed = await list.handler({}, ctx(),);
      expect(listed.isError,).not.toBe(true,);
      const body = JSON.parse(listed.content,) as { projects: Array<{ id: string }> };
      const raw = await enrolmentRow("tool-inst:new", body.projects[0]!.id,);
      expect(raw?.credential_id,).toBeNull();
      expect(JSON.parse(raw!.caps,) as string[],).toEqual(["chat",],);
    },);
  });

  it("existing project via projects_list leaves its enrolment untouched", async () => {
    const summary = await syncProject(fixture.db, master,);
    await withBootIdentity("tool-inst:existing", ["chat",], async () => {
      const stamp = "2000-01-01T00:00:00.000Z";
      const bound = {
        instance_id: "tool-inst:existing",
        project_id: summary.id,
        caps: JSON.stringify(["rag",],),
        last_heartbeat_at: stamp,
        credential_id: "cred-tool",
      };

      await fixture.db
        .insertInto("instance_projects",)
        .values(bound,)
        .onConflict((oc,) => oc.columns(["instance_id", "project_id",],).doUpdateSet(bound,))
        .execute();

      const [list,] = createProjectTools(master,);
      const listed = await list.handler({}, ctx(),);
      expect(listed.isError,).not.toBe(true,);
      const raw = await enrolmentRow("tool-inst:existing", summary.id,);
      expect(raw?.credential_id,).toBe("cred-tool",);
      expect(JSON.parse(raw!.caps,) as string[],).toEqual(["rag",],);
      expect(raw?.last_heartbeat_at,).toBe(stamp,);
    },);
  });

  it("announce failure inside projects_list still returns the list", async () => {
    const repo = await buildRepo("toolfail",);
    await withBootIdentity("tool-inst:fail", ["chat",], async () => {
      await sql`CREATE TRIGGER fail_tool_enrol BEFORE INSERT ON instance_projects BEGIN SELECT RAISE(ABORT, 'enrol boom'); END`
        .execute(fixture.db,);

      try {
        const [list,] = createProjectTools(repo,);
        const listed = await list.handler({}, ctx(),);
        expect(listed.isError,).not.toBe(true,);
        const body = JSON.parse(listed.content,) as { projects: Array<{ id: string }> };
        expect(body.projects[0]?.id,).toBeDefined();
      } finally {
        await sql`DROP TRIGGER IF EXISTS fail_tool_enrol`.execute(fixture.db,);
      }
    },);
  });

  it("projects_list under LOOP_LORE_NO_SELF_ANNOUNCE=1 registers but enrols nothing", async () => {
    const repo = await buildRepo("tooloptout",);
    await withBootIdentity("tool-inst:optout", ["chat",], async () => {
      const previous = process.env.LOOP_LORE_NO_SELF_ANNOUNCE;
      process.env.LOOP_LORE_NO_SELF_ANNOUNCE = "1";
      let projectId = "";
      try {
        const [list,] = createProjectTools(repo,);
        const listed = await list.handler({}, ctx(),);
        expect(listed.isError,).not.toBe(true,);
        projectId = (JSON.parse(listed.content,) as { projects: Array<{ id: string }> }).projects[0]!.id;
      } finally {
        if (previous === undefined) { delete process.env.LOOP_LORE_NO_SELF_ANNOUNCE; }
        else { process.env.LOOP_LORE_NO_SELF_ANNOUNCE = previous; }
      }

      expect(await enrolmentRow("tool-inst:optout", projectId,),).toBeUndefined();
    },);
  });

  it("is member-gated in the registry like other read tools", () => {
    const entry = registryEntryFor(PROJECTS_LIST,);
    expect(entry,).toBeDefined();
    expect(entryVisibleToRole(entry!, "member",),).toBe(true,);
    expect(entryVisibleToRole(entry!, "guest",),).toBe(false,);
    expect(registryEntryFor(PROJECT_WORKTREES,)?.sideEffects,).toBe("none",);
  });
});
