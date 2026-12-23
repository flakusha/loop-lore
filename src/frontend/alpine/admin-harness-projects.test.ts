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

  test("501 lands on the dedicated unavailable state, not the error channel", async () => {
    handler = async () =>
      Response.json(
        { error: "Principal-scoped project reads are not implemented yet", code: "NOT_IMPLEMENTED", },
        { status: 501, },
      );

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
    handler = async () => Response.json({ error: "forbidden", }, { status: 403, },);
    const s = state();
    await harnessProjects.loadHarnessProjects.call(s,);

    expect(s.harnessProjectsUnavailable,).toBe(false,);
    expect(s.harnessProjectsError,).toBe("You do not have permission to view harness data.",);
    expect(s.harnessProjects,).toEqual([],);
  });
});
