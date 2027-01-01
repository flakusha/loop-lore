// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { type ProjectWorktreeSummary, rollupOf, } from "./project-git-facts";

function worktree(overrides: Partial<ProjectWorktreeSummary> = {},): ProjectWorktreeSummary {
  return {
    ref: "wt",
    relPath: "tree/wt",
    absPath: "/repo/tree/wt",
    branch: "wt",
    shaShort: null,
    isMaster: false,
    locked: false,
    dirtyState: "clean",
    dirtyFiles: 0,
    ahead: null,
    behind: null,
    ownerLane: null,
    recentCommits: [],
    diffShortstat: null,
    diskBytes: null,
    freshness: "live",
    probedAt: null,
    ...overrides,
  };
}

describe("rollupOf", () => {
  test("an empty worktree list rolls up to zeroes and no activity", () => {
    expect(rollupOf([],),).toEqual({
      worktrees: 0,
      dirty: 0,
      unpushedCommits: 0,
      locked: 0,
      lastActivityAt: null,
    },);
  });

  test("counts worktrees, dirty rows, locks, and summed unpushed commits", () => {
    const worktrees = [
      worktree({ ref: "a", dirtyState: "dirty", dirtyFiles: 3, ahead: 2, locked: true, },),
      worktree({ ref: "b", dirtyState: "unknown", dirtyFiles: null, ahead: null, },),
      worktree({ ref: "c", dirtyState: "clean", ahead: 3, },),
    ];

    expect(rollupOf(worktrees,),).toEqual({
      worktrees: 3,
      dirty: 1,
      unpushedCommits: 5,
      locked: 1,
      lastActivityAt: null,
    },);
  });

  test("picks the latest parseable timestamp across probes and commit dates", () => {
    const worktrees = [
      worktree({
        ref: "a",
        probedAt: "2026-01-01T10:00:00.000Z",
        recentCommits: [
          { sha: "aaa", subject: "old", date: "2026-02-01", },
          { sha: "aab", subject: "new", date: "2026-03-01", },
        ],
      },),
      worktree({
        ref: "b",
        probedAt: "not-a-date",
        recentCommits: [{ sha: "bbb", subject: "", date: "", },],
      },),
    ];

    expect(rollupOf(worktrees,).lastActivityAt,).toBe("2026-03-01",);
  });

  test("compares timestamps by instant, not by string order", () => {
    const worktrees = [
      worktree({
        ref: "a",
        probedAt: "2026-01-02T00:00:01.000Z",
        recentCommits: [{ sha: "aaa", subject: "", date: "2026-01-01T23:59:59.000Z", },],
      },),
      worktree({ ref: "b", probedAt: "2026-01-01T12:00:00.000Z", },),
    ];

    expect(rollupOf(worktrees,).lastActivityAt,).toBe("2026-01-02T00:00:01.000Z",);
  });

  test("returns null activity when no timestamp parses", () => {
    const worktrees = [
      worktree({ probedAt: null, recentCommits: [{ sha: "aaa", subject: "", date: "never", },], },),
      worktree({ probedAt: "", recentCommits: [{ sha: "bbb", subject: "", date: "", },], },),
    ];

    expect(rollupOf(worktrees,).lastActivityAt,).toBeNull();
  });
});
