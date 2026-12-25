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
import { tick, until, } from "../test-support";
import {
  type InstanceProjectListEntry,
  loadProjectInstances,
  loadProjects,
  type ProjectSummary,
  revokeProjectInstance,
  setFetch,
} from "./api";
import { PANE_HINTS, PANE_LABELS, PANE_ORDER, } from "./panes";
import {
  formatInstanceLine,
  formatProjectLine,
  formatRemoteLine,
  formatWorktreeLine,
  HarnessProjects,
} from "./projects";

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

/** A recorded global-fetch (postAction) call. */
interface FetchCall {
  url: string;
  method: string;
}

const ORIGINAL_FETCH = globalThis.fetch;

/**
 * Mutable-instances GET route (via the setFetch seam) plus, optionally, a
 * global-fetch DELETE stub for revoke. A successful (or 404) DELETE drops
 * the instance from the mutable list, like the server would.
 * @param initial - instances served by the GET route
 * @param projects - project list payload
 * @param deleteStatus - status for the DELETE stub (default 200)
 * @returns recorded calls and a setter for the served instances
 */
function revokableRoute(
  initial: InstanceProjectListEntry[],
  projects: unknown,
  deleteStatus = 200,
  gate?: Promise<void>,
): { getCalls: Call[]; deleteCalls: FetchCall[]; setInstances: (next: InstanceProjectListEntry[],) => void } {
  let current = [...initial,];
  const getCalls: Call[] = [];
  const fetchStub = async (url: string, opts?: SafeFetchOptions,) => {
    const path = new URL(url,).pathname;
    getCalls.push({ path, method: opts?.method ?? "GET", },);
    if (path.endsWith("/instances",)) {
      return { ok: true, data: { instances: current, }, status: 200, headers: new Headers(), } as FetchResult<unknown>;
    }

    return { ok: true, data: projects, status: 200, headers: new Headers(), } as FetchResult<unknown>;
  };

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
  const deleteCalls: FetchCall[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
    const url = String(input,);
    deleteCalls.push({ url, method: init?.method ?? "GET", },);
    if (gate !== undefined) { await gate; }
    if (deleteStatus === 200 || deleteStatus === 404) {
      const instanceId = new URL(url,).searchParams.get("instanceId",);
      current = current.filter((entry,) => entry.instanceId !== instanceId);
    }

    return new Response(
      JSON.stringify(
        deleteStatus === 200
          ? { instanceId: new URL(url,).searchParams.get("instanceId",), projectId: "prj-1", revoked: true, }
          : { error: "boom", },
      ),
      {
        status: deleteStatus,
        headers: { "content-type": "application/json", },
      },
    );
  }) as typeof globalThis.fetch;

  return {
    getCalls,
    deleteCalls,
    setInstances: (next,) => {
      current = [...next,];
    },
  };
}

afterEach(() => {
  setFetch(safeFetch,);
  globalThis.fetch = ORIGINAL_FETCH;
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

describe("HarnessProjects cursor", () => {
  it("selects the first instance row and wraps at both ends (arrows and j/k)", async () => {
    revokableRoute([FRESH, STALE,], { projects: [PROJECT,], },);
    const pane = new HarnessProjects();
    await pane.load("tok",);

    expect(pane.selectedRow()?.instance.instanceId,).toBe("inst-fresh",);
    let lines = pane.render(80, true,);
    expect(lines.find((line,) => line.startsWith("> ",)),).toContain("inst-fresh",);
    expect(lines.filter((line,) => line.startsWith("> ",)),).toHaveLength(1,);

    pane.handleInput("j",);
    expect(pane.selectedRow()?.instance.instanceId,).toBe("inst-stale",);
    pane.handleInput("j",); // wraps past the end, like sibling MenuList panes
    expect(pane.selectedRow()?.instance.instanceId,).toBe("inst-fresh",);
    pane.handleInput("k",); // wraps past the start
    expect(pane.selectedRow()?.instance.instanceId,).toBe("inst-stale",);
    pane.handleInput("\u001b[B",); // Down arrow wraps to the first row
    expect(pane.selectedRow()?.instance.instanceId,).toBe("inst-fresh",);
    lines = pane.render(80, true,);
    expect(lines.find((line,) => line.startsWith("> ",)),).toContain("inst-fresh",);
  });

  it("moves across project boundaries in render order", async () => {
    const second = { ...PROJECT, id: "prj-2", displayName: "other", };
    const other: InstanceProjectListEntry = { ...FRESH, instanceId: "inst-other", projectId: "prj-2", };
    // Two projects, one instance each: stub by project path.
    const fetchStub = async (url: string,) => {
      const path = new URL(url,).pathname;
      if (path.endsWith("/instances",)) {
        return {
          ok: true,
          data: { instances: path.includes("/prj-2/",) ? [other,] : [FRESH,], },
          status: 200,
          headers: new Headers(),
        } as FetchResult<unknown>;
      }

      return { ok: true, data: { projects: [PROJECT, second,], }, status: 200, headers: new Headers(), } as FetchResult<
        unknown
      >;
    };

    setFetch(fetchStub as Parameters<typeof setFetch>[0],);
    const pane = new HarnessProjects();
    await pane.load("tok",);

    expect(pane.selectedRow()?.instance.instanceId,).toBe("inst-fresh",);
    pane.handleInput("j",);
    expect(pane.selectedRow()?.instance.instanceId,).toBe("inst-other",);
    expect(pane.selectedRow()?.projectId,).toBe("prj-2",);
    const marked = pane.render(80, true,).find((line,) => line.startsWith("> ",))!;
    expect(marked,).toContain("inst-other",);
  });

  it("is a no-op when no instances exist", async () => {
    const { deleteCalls, } = revokableRoute([], { projects: [PROJECT,], },);
    const pane = new HarnessProjects();
    await pane.load("tok",);

    pane.handleInput("j",);
    pane.handleInput("r",);
    pane.handleInput("r",);
    await tick(3,);
    expect(pane.selectedRow(),).toBe(undefined,);
    expect(deleteCalls,).toHaveLength(0,);
    expect(pane.render(80, true,).some((line,) => line.startsWith("> ",)),).toBe(false,);
  });

  it("keeps the cursor on the same instanceId across a reordered reload", async () => {
    const { setInstances, } = revokableRoute([FRESH, STALE,], { projects: [PROJECT,], },);
    const pane = new HarnessProjects();
    await pane.load("tok",);
    pane.handleInput("j",); // inst-stale

    setInstances([STALE, FRESH,],);
    await pane.load("tok",);

    expect(pane.selectedRow()?.instance.instanceId,).toBe("inst-stale",);
  });

  it("clamps to the nearest row when the selected instance vanishes, and clears when all do", async () => {
    const { setInstances, } = revokableRoute([FRESH, STALE,], { projects: [PROJECT,], },);
    const pane = new HarnessProjects();
    await pane.load("tok",);
    pane.handleInput("j",); // inst-stale at index 1

    setInstances([FRESH,],);
    await pane.load("tok",);
    expect(pane.selectedRow()?.instance.instanceId,).toBe("inst-fresh",);

    setInstances([],);
    await pane.load("tok",);
    expect(pane.selectedRow(),).toBe(undefined,);
  });
});

describe("HarnessProjects revoke", () => {
  it("arms on r, disarms on Esc/other keys without firing, and confirm encodes ids into the DELETE", async () => {
    const weird: InstanceProjectListEntry = { ...FRESH, instanceId: "inst/a b", };
    const { deleteCalls, } = revokableRoute([weird,], { projects: [{ ...PROJECT, },], },);
    const pane = new HarnessProjects();
    await pane.load("tok",);

    pane.handleInput("r",);
    expect(pane.render(80, true,).join("\n",),).toContain("press r again to confirm revoke inst/a b",);
    pane.handleInput("\u001b",); // Esc disarms
    expect(pane.render(80, true,).join("\n",),).not.toContain("confirm revoke",);

    pane.handleInput("r",);
    pane.handleInput("j",); // any other key disarms too
    await tick(3,);
    expect(deleteCalls,).toHaveLength(0,);

    pane.handleInput("r",);
    pane.handleInput("r",); // confirm
    await until(() => deleteCalls.length === 1);
    expect(deleteCalls[0]?.method,).toBe("DELETE",);
    expect(deleteCalls[0]?.url,).toContain("/api/v1/projects/prj-1/enrol?instanceId=inst%2Fa%20b",);
    await until(() => pane.selectedRow() === undefined);
    expect(pane.render(80, true,).join("\n",),).toContain("no instances enrolled",);
  });

  it("refetches silently on 404 (row already gone)", async () => {
    const { deleteCalls, } = revokableRoute([FRESH,], { projects: [PROJECT,], }, 404,);
    const pane = new HarnessProjects();
    await pane.load("tok",);

    pane.handleInput("r",);
    pane.handleInput("r",);
    await until(() => deleteCalls.length === 1 && pane.selectedRow() === undefined);

    const rows = pane.render(80, true,).join("\n",);
    expect(rows,).not.toContain("revoke failed",);
    expect(rows,).toContain("loop-lore",);
  });

  it("lands a 500 on the project section only, list and cursor intact", async () => {
    const { deleteCalls, } = revokableRoute([FRESH, STALE,], { projects: [PROJECT,], }, 500,);
    const pane = new HarnessProjects();
    await pane.load("tok",);

    pane.handleInput("r",);
    pane.handleInput("r",);
    await until(() => deleteCalls.length === 1);
    await tick(5,);

    const rows = pane.render(80, true,).join("\n",);
    expect(rows,).toContain("revoke failed: boom",);
    expect(rows,).toContain("loop-lore",);
    expect(rows,).toContain("inst-fresh",);
    expect(pane.selectedRow()?.instance.instanceId,).toBe("inst-fresh",);
  });

  it("fires exactly one DELETE when r is pressed repeatedly during flight", async () => {
    const { promise, resolve, } = Promise.withResolvers<void>();
    const { deleteCalls, } = revokableRoute([FRESH,], { projects: [PROJECT,], }, 200, promise,);
    const pane = new HarnessProjects();
    await pane.load("tok",);

    pane.handleInput("r",);
    pane.handleInput("r",); // in flight now
    pane.handleInput("r",);
    pane.handleInput("r",);
    resolve();
    await until(() => pane.selectedRow() === undefined);
    await tick(3,);
    expect(deleteCalls,).toHaveLength(1,);
  });
});

describe("revokeProjectInstance", () => {
  it("DELETEs the enrol endpoint with encoded ids and returns the ack", async () => {
    const { deleteCalls, } = revokableRoute([], { projects: [], },);

    const result = await revokeProjectInstance("prj/1", "inst a", "tok",);

    expect(deleteCalls[0],).toEqual({
      url: expect.stringContaining("/api/v1/projects/prj%2F1/enrol?instanceId=inst%20a",),
      method: "DELETE",
    },);

    expect(result.ok && result.data.revoked,).toBe(true,);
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

describe("formatRemoteLine", () => {
  it("prefers the fetch URL over the push URL", () => {
    const line = formatRemoteLine({
      name: "origin",
      fetchUrl: "https://f.example/repo.git",
      pushUrl: "https://p.example/repo.git",
    },);

    expect(line,).toBe("  remote origin https://f.example/repo.git",);
  });

  it("falls back to the push URL when the fetch URL is absent", () => {
    const line = formatRemoteLine({
      name: "origin",
      fetchUrl: null,
      pushUrl: "https://p.example/repo.git",
    },);

    expect(line,).toBe("  remote origin https://p.example/repo.git",);
  });

  it("renders an empty URL when neither remote URL is known", () => {
    const line = formatRemoteLine({ name: "upstream", fetchUrl: null, pushUrl: null, },);

    expect(line,).toBe("  remote upstream ",);
  });

  it("escapes braces and truncates long fields", () => {
    const line = formatRemoteLine({
      name: "{evil}",
      fetchUrl: `https://example.invalid/${"a".repeat(60,)}`,
      pushUrl: null,
    },);

    expect(line,).toContain("{open}evil{close}",);
    expect(line,).not.toContain("{evil}",);
    expect(line,).toContain("…",);
    expect(line,).not.toContain("a".repeat(48,),);
  });
});
