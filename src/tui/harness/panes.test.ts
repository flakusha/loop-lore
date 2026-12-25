// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * PANE_HINTS regression: each pane's header hint must advertise every key
 * that pane's handlers actually consume, so the header (panes.ts) cannot
 * drift from the pane's own inline hint or from its action controller.
 * The settings pane keys are checked exhaustively, key by handler site:
 * `e` index.ts settings dispatch (toggleEnabled draft), `space` index.ts
 * (toggleSelectedAck), `s` index.ts (beginSaveConfirm), `r`
 * harness-settings.ts handleInput (toggleRepoAccess), `d`/`t`/`m`
 * settings-actions.ts handleInput (delete / profile toggle / metrics),
 * `Tab` index.ts pane cycling. Transient `y`/`n` confirm keys are
 * prompted inline by the confirm states themselves and are not header
 * keys. Resource contract: the fetch seam is restored after every test;
 * no ports, no subprocess and no DB.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, } from "../../utils/safe-fetch/types";
import { type ProjectSummary, setFetch, type SettingsProfile, type SettingsView, } from "./api";
import { HarnessReports, } from "./harness-reports";
import { HarnessSettings, } from "./harness-settings";
import { PANE_HINTS, } from "./panes";
import { HarnessProjects, } from "./projects";
import { HarnessSettingsActions, } from "./settings-actions";
const ORIGINAL_FETCH = globalThis.fetch;

const PROFILE: SettingsProfile = {
  name: "omp-main",
  flavor: "omp",
  transport: "acp",
  usageClasses: [],
  subscriptionBacked: true,
  noteKey: "harness.tos.note.omp",
  tosGrayzoneAcknowledged: true,
  availability: { available: true, version: "omp 1.2", },
  enabled: true,
};

const VIEW: SettingsView = { enabled: true, repoAccessEnabled: false, profiles: [PROFILE,], };

/** Bracketed key tokens of a hint string, in order. */
function hintKeys(hint: string,): string[] {
  const keys: string[] = [];
  for (const match of hint.matchAll(/\[(.+?)\]/g,)) {
    keys.push(match[1]!,);
  }

  return keys;
}

/** Stub the fetch seam: metrics text for the scrape, the view otherwise. */
function stubOk(): void {
  const fetchStub = async (url: string,) =>
    ({
      ok: true,
      data: url.includes("/metrics",) ? "runs_total 3" : VIEW,
      status: 200,
      headers: new Headers(),
    }) as FetchResult<unknown>;

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
}

/** One macrotask lets fired-and-forgotten action fetches settle. */
function settle(): Promise<void> {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setTimeout(resolve, 0,);
  return promise;
}

afterEach(() => {
  setFetch(safeFetch,);
},);

describe("settings pane hint", () => {
  it("lists every implemented settings key exactly once", () => {
    expect(hintKeys(PANE_HINTS.settings,),).toEqual([
      "e",
      "r",
      "space",
      "n",
      "[",
      "]",
      "a",
      "E",
      "d",
      "t",
      "m",
      "s",
      "Tab",
    ],);
  });

  it("advertises every key HarnessSettingsActions consumes", async () => {
    stubOk();
    const hinted = hintKeys(PANE_HINTS.settings,);
    const consumed: string[] = [];
    // Probe behaviorally (fresh controller per key so the delete-confirm
    // state cannot leak between keys): a handler added to
    // settings-actions.ts is discovered here and fails the hint check
    // below until the header hint is updated to advertise it.
    for (const key of "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      const actions = new HarnessSettingsActions({
        requestRender: () => {
          /* probe only */
        },
        onView: () => {
          /* probe only */
        },
        onError: () => {
          /* probe only */
        },
      },);

      if (actions.handleInput(key, PROFILE,)) {
        consumed.push(key,);
      }
    }

    await settle();

    expect(consumed,).toContain("d",);
    expect(consumed,).toContain("t",);
    expect(consumed,).toContain("m",);
    for (const key of consumed) {
      expect(hinted,).toContain(key,);
    }
  });

  it("matches the settings pane's own inline focused hint", async () => {
    stubOk();
    const settings = new HarnessSettings();
    await settings.load("tok",);

    const rows = settings.render(80, true,);
    const inline = rows.find((row,) => row.includes("[e] enable",));
    expect(inline,).toBeDefined();
    expect(hintKeys(PANE_HINTS.settings,).sort(),).toEqual(hintKeys(inline!,).sort(),);
  });
});

describe("reports pane hint", () => {
  const REPORT_ROW = {
    ts: "2026-12-24T00:00:00Z",
    source: "check",
    category: "tooling_failure",
    tool: "bun test",
    detail: "one failing suite",
    count: 1,
  };

  /** Fetch URLs seen by the stubbed reports route. */
  let reportFetches: string[];
  /** Stub the reports route: one row on the page, 60 rows total (two pages). */
  function stubReports(): void {
    reportFetches = [];
    const fetchStub = async (url: string,) => {
      reportFetches.push(url,);
      return {
        ok: true,
        data: { items: [REPORT_ROW,], total: 60, },
        status: 200,
        headers: new Headers(),
      } as FetchResult<unknown>;
    };

    setFetch(fetchStub as Parameters<typeof setFetch>[0],);
  }

  it("lists every implemented reports key exactly once", () => {
    expect(hintKeys(PANE_HINTS.reports,),).toEqual(["n", "p", "f", "c", "Tab",],);
  });

  /** Fresh loaded pane, so each probe starts from offset 0 and no filters. */
  async function freshReports(): Promise<HarnessReports> {
    const reports = new HarnessReports();
    await reports.load("tok",);
    return reports;
  }

  it("advertises every key HarnessReports consumes", async () => {
    stubReports();
    // Probe behaviorally: a consumed key triggers a reload fetch (paging
    // and filter cycling both hit the route). Each key gets a fresh pane
    // so prior probes cannot mask consumption; the prev-page key only
    // pages once a page is loaded, so it is probed from page 2.
    const consumed: string[] = [];
    for (
      const [key, prep,] of [
        ["n", async (_pane: HarnessReports,) => {/* page 1: next pages forward */},],
        ["p", async (pane: HarnessReports,) => {
          pane.handleInput("n",);
          await settle();
        },],
        ["f", async (_pane: HarnessReports,) => {/* filters cycle from page 1 */},],
        ["c", async (_pane: HarnessReports,) => {/* filters cycle from page 1 */},],
      ] as const
    ) {
      reportFetches.length = 0;
      const pane = await freshReports();
      await prep(pane,);
      reportFetches.length = 0;
      pane.handleInput(key,);
      await settle();
      if (reportFetches.length > 0) { consumed.push(key,); }
    }

    const idle = await freshReports();
    reportFetches.length = 0;
    idle.handleInput("x",);
    await settle();

    expect(consumed,).toEqual(["n", "p", "f", "c",],);
    expect(reportFetches.length,).toBe(0,);
    for (const key of consumed) {
      expect(hintKeys(PANE_HINTS.reports,),).toContain(key,);
    }
  });

  it("matches the reports pane's own inline focused hint", async () => {
    stubReports();
    const reports = new HarnessReports();
    await reports.load("tok",);

    const rows = reports.render(80, true,);
    const inline = rows.find((row,) => row.includes("[n]",));
    expect(inline,).toBeDefined();
    expect(hintKeys(PANE_HINTS.reports,).sort(),).toEqual(hintKeys(inline!,).sort(),);
  });
});

describe("projects pane hint", () => {
  const INSTANCE = {
    instanceId: "inst-1",
    projectId: "p1",
    caps: [],
    lastHeartbeatAt: "2026-12-24T00:00:00Z",
    stale: false,
  };

  const PROJECT: ProjectSummary = {
    id: "p1",
    identityKey: "key-1",
    displayName: "Loop Lore",
    root: "/repo",
    commonDir: null,
    freshness: "cached",
    probedAt: null,
    rollup: { worktrees: 0, dirty: 0, unpushedCommits: 0, locked: 0, lastActivityAt: null, },
    worktrees: [],
    remotes: [],
  };

  /** Fetch URLs seen by the stubbed projects routes. */
  let projectFetches: string[];
  /** Stub the projects list and per-project instances routes. */
  function stubProjects(): void {
    projectFetches = [];
    const fetchStub = async (url: string,) => {
      projectFetches.push(url,);
      const data = url.includes("/instances",) ? { instances: [INSTANCE,], } : { projects: [PROJECT,], };
      return { ok: true, data, status: 200, headers: new Headers(), } as FetchResult<unknown>;
    };

    setFetch(fetchStub as Parameters<typeof setFetch>[0],);
  }

  it("lists every implemented projects key exactly once", () => {
    expect(hintKeys(PANE_HINTS.projects,),).toEqual(["r", "j/k", "Tab",],);
  });

  it("advertises the revoke key the projects pane consumes", async () => {
    stubProjects();
    const projects = new HarnessProjects();
    await projects.load("tok",);

    // Two-step revoke: the first r press only arms; the second fires the
    // DELETE. postAction goes through global fetch, not the setFetch seam,
    // so the DELETE needs its own stub (mirrors projects.test.ts).
    const deleteCalls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request,) => {
      const url = String(input,);
      deleteCalls.push(url,);
      return new Response(JSON.stringify({ instanceId: "inst-1", projectId: "p1", revoked: true, },), {
        status: 200,
        headers: { "content-type": "application/json", },
      },);
    }) as typeof globalThis.fetch;

    try {
      projects.handleInput("r",);
      deleteCalls.length = 0;
      projects.handleInput("r",);
      await settle();

      expect(deleteCalls.some((url,) => url.includes("/enrol",)),).toBe(true,);
    } finally {
      globalThis.fetch = ORIGINAL_FETCH;
    }

    expect(hintKeys(PANE_HINTS.projects,),).toContain("r",);
  });

  it("matches the projects pane's own inline focused hint", async () => {
    stubProjects();
    const projects = new HarnessProjects();
    await projects.load("tok",);

    const rows = projects.render(80, true,);
    const inline = rows.find((row,) => row.includes("[r] revoke",));
    expect(inline,).toBeDefined();
    // The inline hint also lists the arrow keys; every header key must
    // appear there (subset, not equality, because of [Up/Down]).
    const inlineKeys = hintKeys(inline!,).filter((key,) => key !== "Up/Down").sort();
    expect(hintKeys(PANE_HINTS.projects,).sort(),).toEqual(inlineKeys,);
  });
});
