// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Scoped projects section: the canonical list decodes into rows, the D-3
 * 501 stub lands on the dedicated unavailable state (never the generic
 * error channel), and a 403 takes the family's admin-required path.
 * Resource contract: globals are restored after every test; no ports.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  harnessProjects,
  type HarnessProjectsState,
} from "./admin-harness-projects";

const globalState = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  showToast?: (type: string, message: string,) => void;
};

const originalFetch = globalState.apiFetch;
const originalToast = globalState.showToast;
const localeHost = globalThis as unknown as { __localeStrings?: unknown };
const originalLocale = localeHost.__localeStrings;
let calls: string[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

const EN = JSON.parse(
  readFileSync(join(import.meta.dir, "../../public/locales/en.json",), "utf8",),
) as Record<string, unknown>;

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  globalState.apiFetch = (url, opts,) => {
    calls.push(url,);
    return handler(url, opts,);
  };

  globalState.showToast = () => {};
  localeHost.__localeStrings = EN;
},);

afterEach(() => {
  globalState.apiFetch = originalFetch;
  globalState.showToast = originalToast;
  localeHost.__localeStrings = originalLocale;
},);

/** One wire project, exact field names from GET /api/v1/projects. */
const PROJECT = {
  id: "prj-1",
  identityKey: "prj_abc",
  displayName: "loop-lore",
  root: "/home/flak/git-ai/loop-lore",
  commonDir: "/home/flak/git-ai/loop-lore/.git",
  freshness: "live" as const,
  probedAt: "2026-12-24T00:00:00.000Z",
  rollup: { worktrees: 1, dirty: 1, unpushedCommits: 2, locked: 0, lastActivityAt: "2026-12-24T00:00:00.000Z", },
  worktrees: [{
    ref: "tree/feature",
    relPath: "tree/feature",
    absPath: "/home/flak/git-ai/loop-lore/tree/feature",
    branch: "feature",
    shaShort: "abc123",
    isMaster: false,
    locked: false,
    dirtyState: "dirty" as const,
    dirtyFiles: 3,
    ahead: 2,
    behind: 1,
    ownerLane: "lane-a",
    recentCommits: [{ sha: "abc123", subject: "feat: thing", date: "2026-12-24T00:00:00.000Z", },],
    diffShortstat: "3 files changed",
    freshness: "live" as const,
    probedAt: "2026-12-24T00:00:00.000Z",
  },],
  remotes: [{ name: "origin", fetchUrl: "https://example.invalid/repo.git", pushUrl: null, },],
};

function state(): HarnessProjectsState {
  return {
    harnessProjects: [],
    loadingHarnessProjects: false,
    harnessProjectsError: "",
    harnessProjectsUnavailable: false,
    selectedHarnessProjectId: "",
    harnessProjectInstances: [],
    loadingHarnessProjectInstances: false,
    harnessProjectInstancesError: "",
  };
}

describe("loadHarnessProjects", () => {
  test("decodes the canonical project list into rows", async () => {
    handler = async () => Response.json({ projects: [PROJECT,], },);
    const s = state();
    await harnessProjects.loadHarnessProjects.call(s,);

    expect(calls,).toEqual(["/api/v1/projects",],);
    expect(s.harnessProjects,).toEqual([PROJECT,],);
    expect(s.harnessProjectsError,).toBe("",);
    expect(s.harnessProjectsUnavailable,).toBe(false,);
    expect(s.loadingHarnessProjects,).toBe(false,);
  });

  test("a shape mismatch clears stale rows and shows the shape error", async () => {
    handler = async () => Response.json({ projects: "not-a-list", },);
    const s = state();
    s.harnessProjects = [PROJECT,];
    await harnessProjects.loadHarnessProjects.call(s,);

    expect(s.harnessProjects,).toEqual([],);
    expect(s.harnessProjectsError,).not.toBe("",);
    expect(s.harnessProjectsUnavailable,).toBe(false,);
  });

  test("a thrown 501 with a server body still lands on the dedicated unavailable state", async () => {
    handler = async () => {
      throw Object.assign(new Error("not implemented",), {
        status: 501,
        body: { error: "Principal-scoped project reads are not implemented yet", code: "NOT_IMPLEMENTED", },
      },);
    };

    const s = state();
    s.harnessProjects = [PROJECT,];
    await harnessProjects.loadHarnessProjects.call(s,);

    expect(s.harnessProjectsUnavailable,).toBe(true,);
    expect(s.harnessProjectsError,).toBe("",);
    expect(s.harnessProjects,).toEqual([],);
  });

  test("a thrown 501 (the real apiFetch path) also lands on unavailable", async () => {
    handler = async () => {
      throw Object.assign(new Error("not implemented",), { status: 501, },);
    };

    const s = state();
    await harnessProjects.loadHarnessProjects.call(s,);

    expect(s.harnessProjectsUnavailable,).toBe(true,);
    expect(s.harnessProjectsError,).toBe("",);
  });

  test("403 takes the admin-required error path", async () => {
    handler = async () => {
      throw Object.assign(new Error("forbidden",), { status: 403, },);
    };

    const s = state();
    await harnessProjects.loadHarnessProjects.call(s,);

    expect(s.harnessProjectsUnavailable,).toBe(false,);
    expect(s.harnessProjectsError,).toBe("You do not have permission to view harness data.",);
    expect(s.harnessProjects,).toEqual([],);
  });
});

const FRESH = {
  instanceId: "inst-fresh",
  projectId: "prj-1",
  caps: ["code",],
  lastHeartbeatAt: "2026-12-24T00:00:00.000Z",
  stale: false,
};

const STALE = {
  instanceId: "inst-stale",
  projectId: "prj-1",
  caps: [],
  lastHeartbeatAt: "2026-12-23T00:00:00.000Z",
  stale: true,
};

const confirmHost = globalThis as unknown as { confirm?: (message?: string,) => boolean };
const originalConfirm = confirmHost.confirm;

afterEach(() => {
  confirmHost.confirm = originalConfirm;
},);

describe("harness project instances", () => {
  test("mixed stale/fresh rows decode with caps and exactly one stale row", async () => {
    handler = async () => Response.json({ instances: [FRESH, STALE,], },);
    const s = state();
    await harnessProjects.selectHarnessProject.call(s, "prj-1",);

    expect(calls,).toEqual(["/api/v1/projects/prj-1/instances",],);
    expect(s.harnessProjectInstances,).toEqual([FRESH, STALE,],);
    expect(s.harnessProjectInstances.filter((i,) => i.stale),).toHaveLength(1,);
    expect(s.harnessProjectInstancesError,).toBe("",);
    expect(s.loadingHarnessProjectInstances,).toBe(false,);
  });

  test("empty array lands on the empty state payload", async () => {
    handler = async () => Response.json({ instances: [], },);
    const s = state();
    await harnessProjects.selectHarnessProject.call(s, "prj-1",);

    expect(s.harnessProjectInstances,).toEqual([],);
    expect(s.harnessProjectInstancesError,).toBe("",);
  });

  test("fetch failure sets the section error and keeps the projects list", async () => {
    handler = async () =>
      Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, body: { error: "boom", }, },),);

    const s = state();
    s.harnessProjects = [PROJECT,];
    await harnessProjects.selectHarnessProject.call(s, "prj-1",);

    expect(s.harnessProjectInstancesError,).not.toBe("",);
    expect(s.harnessProjects,).toEqual([PROJECT,],);
  });

  test("selection change refetches instances for the new project", async () => {
    handler = async () => Response.json({ instances: [], },);
    const s = state();
    await harnessProjects.selectHarnessProject.call(s, "prj-1",);
    await harnessProjects.selectHarnessProject.call(s, "prj-2",);

    expect(calls,).toEqual(["/api/v1/projects/prj-1/instances", "/api/v1/projects/prj-2/instances",],);
    expect(s.selectedHarnessProjectId,).toBe("prj-2",);
  });

  test("revoke issues DELETE for the instance then refetches the list", async () => {
    confirmHost.confirm = () => true;
    const deletes: string[] = [];
    let listed = false;
    handler = async (url, opts,) => {
      if (opts?.method === "DELETE") {
        deletes.push(url,);
        return Response.json({ revoked: true, },);
      }

      listed = true;
      return Response.json({ instances: listed && deletes.length > 0 ? [] : [FRESH,], },);
    };

    const s = state();
    s.selectedHarnessProjectId = "prj-1";
    s.harnessProjectInstances = [FRESH,];
    await harnessProjects.revokeHarnessProjectInstance.call(s, "inst-fresh",);

    expect(deletes,).toEqual(["/api/v1/projects/prj-1/enrol?instanceId=inst-fresh",],);
    expect(calls.at(-1,),).toBe("/api/v1/projects/prj-1/instances",);
    expect(s.harnessProjectInstances,).toEqual([],);
    expect(s.harnessProjectInstancesError,).toBe("",);
  });

  test("revoke 404 refetches without surfacing an error", async () => {
    confirmHost.confirm = () => true;
    handler = async (_url, opts,) => {
      if (opts?.method === "DELETE") {
        throw Object.assign(new Error("gone",), { status: 404, },);
      }

      return Response.json({ instances: [], },);
    };

    const s = state();
    s.selectedHarnessProjectId = "prj-1";
    s.harnessProjectInstances = [FRESH,];
    await harnessProjects.revokeHarnessProjectInstance.call(s, "inst-fresh",);

    expect(calls,).toContain("/api/v1/projects/prj-1/enrol?instanceId=inst-fresh",);
    expect(calls.at(-1,),).toBe("/api/v1/projects/prj-1/instances",);
    expect(s.harnessProjectInstances,).toEqual([],);
    expect(s.harnessProjectInstancesError,).toBe("",);
  });

  test("revoke declined at confirm sends nothing", async () => {
    confirmHost.confirm = () => false;
    handler = async () => Response.json({ instances: [FRESH,], },);
    const s = state();
    s.selectedHarnessProjectId = "prj-1";
    await harnessProjects.revokeHarnessProjectInstance.call(s, "inst-fresh",);

    expect(calls,).toEqual([],);
  });
});
