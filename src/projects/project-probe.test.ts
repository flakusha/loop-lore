// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { type ProjectSummary, type ProjectWorktreeSummary, } from "./project-git-facts";
import { cachedProbe, clearProjectProbeCache, rememberProbe, } from "./project-probe";

function worktree(absPath: string,): ProjectWorktreeSummary {
  return {
    ref: "main",
    relPath: ".",
    absPath,
    branch: "main",
    shaShort: "abc1234",
    isMaster: true,
    locked: false,
    dirtyState: "clean",
    dirtyFiles: 0,
    ahead: 0,
    behind: 0,
    ownerLane: null,
    recentCommits: [],
    diffShortstat: null,
    diskBytes: null,
    freshness: "live",
    probedAt: null,
  };
}

function summary(id: string, commonDir: string, worktreePaths: string[],): ProjectSummary {
  return {
    id,
    identityKey: `key-${id}`,
    displayName: id,
    root: worktreePaths[0]!,
    commonDir,
    freshness: "live",
    probedAt: null,
    rollup: { worktrees: worktreePaths.length, dirty: 0, unpushedCommits: 0, locked: 0, lastActivityAt: null, },
    worktrees: worktreePaths.map((p,) => worktree(p,)),
    remotes: [],
  };
}

afterEach(() => {
  clearProjectProbeCache();
},);

describe("probe cache aliases", () => {
  test("re-probe of the same commonDir drops aliases from the prior probe", () => {
    const commonDir = "/tmp/pp-test/.git";
    rememberProbe(summary("prj-one", commonDir, ["/tmp/pp-test/old-wt",],), "/tmp/pp-test/old-wt",);
    expect(cachedProbe("/tmp/pp-test/old-wt",)?.id,).toBe("prj-one",);

    rememberProbe(summary("prj-two", commonDir, ["/tmp/pp-test/new-wt",],), "/tmp/pp-test/new-wt",);
    expect(cachedProbe("/tmp/pp-test/old-wt",),).toBeNull();
    expect(cachedProbe("/tmp/pp-test/new-wt",)?.id,).toBe("prj-two",);
  });

  test("expiry evicts the entry (and its aliases) and returns null", () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      rememberProbe(summary("prj-exp", "/tmp/pp-exp/.git", ["/tmp/pp-exp/wt",],), "/tmp/pp-exp/wt",);
      expect(cachedProbe("/tmp/pp-exp/wt",)?.id,).toBe("prj-exp",);
      now += 5_001;
      expect(cachedProbe("/tmp/pp-exp/wt",),).toBeNull();
      // Aliases were evicted with the entry: rewinding the clock cannot resurrect it.
      now -= 5_001;
      expect(cachedProbe("/tmp/pp-exp/wt",),).toBeNull();
    } finally {
      Date.now = realNow;
    }
  });
});
