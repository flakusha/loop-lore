// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * project-tools.test.ts — read-only project tools bound to a resolved
 * worktree root: live list/worktrees from the bound project only, scope
 * refusal for foreign projects, unbound/unscoped refusals otherwise.
 * Resource contract: unique mkdtemp git fixtures, own test DB, removed
 * in afterAll. No ports, no env, no sleeps.
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { execFileSync, } from "node:child_process";
import { mkdtemp, rm, writeFile, } from "node:fs/promises";
import { join, } from "node:path";
import type { ToolExecutionContext, } from "../plugins/types";
import { syncProject, } from "../projects/project-service";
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

  it("is member-gated in the registry like other read tools", () => {
    const entry = registryEntryFor(PROJECTS_LIST,);
    expect(entry,).toBeDefined();
    expect(entryVisibleToRole(entry!, "member",),).toBe(true,);
    expect(entryVisibleToRole(entry!, "guest",),).toBe(false,);
    expect(registryEntryFor(PROJECT_WORKTREES,)?.sideEffects,).toBe("none",);
  });
});
