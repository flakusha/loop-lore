// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Projects pane: registered in the pane order, canonical load renders
 * tier/rollup/worktree rows, and the D-3 501 stub renders its dedicated
 * state. Resource contract: the fetch seam is restored after every test;
 * no ports, no subprocess, no DB.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import {
  type InstanceProjectListEntry,
  loadProjectInstances,
  loadProjects,
  type ProjectSummary,
  setFetch,
} from "./api";
import { PANE_HINTS, PANE_LABELS, PANE_ORDER, } from "./panes";
import { formatInstanceLine, formatProjectLine, formatWorktreeLine, HarnessProjects, } from "./projects";

const PROJECT: ProjectSummary = {
  id: "prj-1",
  identityKey: "prj_abc",
  displayName: "loop-lore",
  root: "/home/flak/git-ai/loop-lore",
  commonDir: "/home/flak/git-ai/loop-lore/.git",
  freshness: "cached",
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
    dirtyState: "dirty",
    dirtyFiles: 3,
    ahead: 2,
    behind: 1,
    ownerLane: "lane-a",
    recentCommits: [{ sha: "abc123", subject: "feat: thing", date: "2026-12-24T00:00:00.000Z", },],
    diffShortstat: "3 files changed",
    diskBytes: 4096,
    freshness: "live",
    probedAt: "2026-12-24T00:00:00.000Z",
  },],
  remotes: [{ name: "origin", fetchUrl: "https://example.invalid/repo.git", pushUrl: null, },],
};

interface Call {
  path: string;
  method: string;
}

/** Answer project GETs from the fixture, recording path and method. */
function route(body: unknown,): Call[] {
  const calls: Call[] = [];
  const fetchStub = async (url: string, opts?: SafeFetchOptions,) => {
    calls.push({ path: new URL(url,).pathname, method: opts?.method ?? "GET", },);

    return { ok: true, data: body, status: 200, headers: new Headers(), } as FetchResult<unknown>;
  };

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
  return calls;
}

const FRESH: InstanceProjectListEntry = {
  instanceId: "inst-fresh",
  projectId: "prj-1",
  caps: ["chat", "rag",],
  lastHeartbeatAt: "2026-12-24T00:00:00.000Z",
  stale: false,
};

const STALE: InstanceProjectListEntry = {
  instanceId: "inst-stale",
  projectId: "prj-1",
  caps: [],
  lastHeartbeatAt: "2026-12-23T00:00:00.000Z",
  stale: true,
};

/**
 * Answer the project list and per-project instances from fixtures.
 * @param instances - payload for the instances route, or an Error for a 500
 * @param projects - project list payload (mutable via the returned getter)
 * @returns recorded calls plus a setter swapping the list payload
 */
function routeWithInstances(
  instances: unknown,
  projects: unknown,
): { calls: Call[]; setProjects: (next: unknown,) => void } {
  const calls: Call[] = [];
  let list = projects;
  const fetchStub = async (url: string, opts?: SafeFetchOptions,) => {
    const path = new URL(url,).pathname;
    calls.push({ path, method: opts?.method ?? "GET", },);
    if (path.endsWith("/instances",)) {
      return instances instanceof Error
        ? { ok: false, error: instances, status: 500, serverMessage: "boom", headers: new Headers(), } as FetchResult<
          unknown
        >
        : { ok: true, data: { instances, }, status: 200, headers: new Headers(), } as FetchResult<unknown>;
    }

    return { ok: true, data: list, status: 200, headers: new Headers(), } as FetchResult<unknown>;
  };

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
  return {
    calls,
    setProjects: (next,) => {
      list = next;
    },
  };
}

/** A fetch stub answering the D-3 501 stub. */
function stub501(): void {
  const fetchStub = async () =>
    ({
      ok: false,
      error: new Error("not implemented",),
      status: 501,
      serverMessage: "Principal-scoped project reads are not implemented yet",
      headers: new Headers(),
    }) as FetchResult<unknown>;

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
}

afterEach(() => {
  setFetch(safeFetch,);
},);

describe("projects pane registration", () => {
  it("is registered in order, labels and hints", () => {
    expect(PANE_ORDER,).toContain("projects",);
    expect(PANE_ORDER[PANE_ORDER.length - 1],).toBe("projects",);
    expect(PANE_LABELS.projects,).toBe("Projects",);
    expect(PANE_HINTS.projects,).toContain("[Tab]",);
  });
});

describe("HarnessProjects", () => {
  it("loads the canonical endpoint and renders tier/rollup rows", async () => {
    const calls = route({ projects: [PROJECT,], },);
    const pane = new HarnessProjects();

    await pane.load("tok",);

    expect(calls[0],).toEqual({ path: "/api/v1/projects", method: "GET", },);
    expect(pane.getItems(),).toEqual([PROJECT,],);
    const rows = pane.render(80, true,).join("\n",);
    expect(rows,).toContain("Projects ←",);
    expect(rows,).toContain("loop-lore",);
    expect(rows,).toContain("[cached]",);
    expect(rows,).toContain("1 wt  1 dirty  2 unpushed  0 locked",);
    expect(rows,).toContain("active 2026-12-24T00:00:00.000Z",);
    expect(rows,).toContain("feature (tree/feature)",);
    expect(rows,).toContain("dirty",);
    expect(rows,).toContain("+2/-1",);
    expect(rows,).toContain("lane lane-a",);
    expect(rows,).toContain("3 files changed",);
    expect(rows,).toContain("feat: thing",);
    expect(rows,).toContain("remote origin https://example.invalid/repo.git",);
    // Legacy-layout caveat: the parent-of-repo root is never rendered.
    expect(rows,).not.toContain("/home/flak/git-ai/loop-lore",);
  });

  it("renders instances with caps and the stale tag on the stale row only", async () => {
    const { calls, } = routeWithInstances([FRESH, STALE,], { projects: [PROJECT,], },);
    const pane = new HarnessProjects();

    await pane.load("tok",);

    expect(calls,).toContainEqual({ path: "/api/v1/projects/prj-1/instances", method: "GET", },);
    const lines = pane.render(80, true,);
    const fresh = lines.find((line,) => line.includes("inst-fresh",))!;
    const stale = lines.find((line,) => line.includes("inst-stale",))!;
    expect(fresh,).toContain("[chat, rag]",);
    expect(fresh,).not.toContain("stale",);
    expect(stale,).toContain("{gray-fg}none{/gray-fg}",);
    expect(stale,).toContain("{yellow-fg}stale{/yellow-fg}",);
    expect(stale,).toContain(STALE.lastHeartbeatAt,);
  });

  it("renders the empty state when no instances are enrolled", async () => {
    routeWithInstances([], { projects: [PROJECT,], },);
    const pane = new HarnessProjects();

    await pane.load("tok",);

    expect(pane.render(80, true,).join("\n",),).toContain("no instances enrolled",);
  });

  it("renders a section error on instances failure and keeps the list", async () => {
    routeWithInstances(new Error("boom",), { projects: [PROJECT,], },);
    const pane = new HarnessProjects();

    await pane.load("tok",);

    const rows = pane.render(80, true,).join("\n",);
    expect(rows,).toContain("instances unavailable:",);
    expect(rows,).toContain("loop-lore",);
  });

  it("refetches instances for the new project id when the list reloads", async () => {
    const { calls, setProjects, } = routeWithInstances([], { projects: [PROJECT,], },);
    const pane = new HarnessProjects();

    await pane.load("tok",);
    setProjects({ projects: [{ ...PROJECT, id: "prj-2", },], },);
    await pane.load("tok",);

    expect(calls,).toContainEqual({ path: "/api/v1/projects/prj-2/instances", method: "GET", },);
  });

  it("renders the dedicated stub state on 501", async () => {
    stub501();
    const pane = new HarnessProjects();

    await pane.load("tok",);

    expect(pane.isUnavailable(),).toBe(true,);
    expect(pane.hasItems(),).toBe(false,);
    expect(pane.loadError(),).toBe(null,);
    const rows = pane.render(80, true,).join("\n",);
    expect(rows,).toContain("Not available for your account yet.",);
  });

  it("escapes braces from wire fields", () => {
    const line = formatProjectLine({ ...PROJECT, displayName: "{evil}", },);
    const worktree = formatWorktreeLine({ ...PROJECT.worktrees[0]!, branch: "{evil}", },);

    expect(line,).toContain("{open}evil{close}",);
    expect(line,).not.toContain("{evil}",);
    expect(worktree,).toContain("{open}evil{close}",);
    expect(formatInstanceLine({ ...FRESH, instanceId: "{evil}", caps: ["{evil}",], },),).not.toContain("{evil}",);
  });
});

describe("loadProjectInstances", () => {
  it("reads the instances endpoint for one project", async () => {
    const { calls, } = routeWithInstances([FRESH,], { projects: [], },);

    const result = await loadProjectInstances("prj-1", "tok",);

    expect(calls[0],).toEqual({ path: "/api/v1/projects/prj-1/instances", method: "GET", },);
    expect(result,).toEqual({ ok: true, data: { instances: [FRESH,], }, },);
  });
});

describe("loadProjects", () => {
  it("reads the projects endpoint and passes the payload through", async () => {
    const calls = route({ projects: [PROJECT,], },);

    const result = await loadProjects("tok",);

    expect(calls[0],).toEqual({ path: "/api/v1/projects", method: "GET", },);
    expect(result,).toEqual({ ok: true, data: { projects: [PROJECT,], }, },);
  });
});
