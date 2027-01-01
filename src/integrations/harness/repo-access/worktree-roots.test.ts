// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  isUnderConfiguredTreeDir,
  isValidWorktreeRoot,
  parseWorktreePorcelain,
  worktreeBasename,
} from "./worktree-roots";

describe("parseWorktreePorcelain", () => {
  it("parses stanzas, marks the first as master, and decodes flags and branch refs", () => {
    const text = [
      "worktree /repo",
      "HEAD 1111111",
      "branch refs/heads/main",
      "",
      "worktree /repo/tree/wt",
      "HEAD 2222222",
      "branch refs/heads/feat-x",
      "locked",
      "prunable gitdir file points to non-existent location",
      "",
      "worktree /repo/bare",
      "bare",
      "",
    ].join("\n",);

    expect(parseWorktreePorcelain(text,),).toEqual([
      {
        path: "/repo",
        headSha: "1111111",
        branch: "main",
        bare: false,
        locked: false,
        prunable: false,
        isMaster: true,
      },
      {
        path: "/repo/tree/wt",
        headSha: "2222222",
        branch: "feat-x",
        bare: false,
        locked: true,
        prunable: true,
        isMaster: false,
      },
      {
        path: "/repo/bare",
        headSha: null,
        branch: null,
        bare: true,
        locked: false,
        prunable: false,
        isMaster: false,
      },
    ],);
  });

  it("handles CRLF line endings and detached HEAD stanzas", () => {
    const text = "worktree /w\r\nHEAD abc\r\nbranch refs/heads/x\r\n\r\nworktree /detached\r\nHEAD def\r\n";
    const entries = parseWorktreePorcelain(text,);
    expect(entries.map((e,) => [e.path, e.headSha, e.branch,]),).toEqual([
      ["/w", "abc", "x",],
      ["/detached", "def", null,],
    ],);
  });

  it("leaves branch values that are not refs/heads/ intact", () => {
    const entries = parseWorktreePorcelain("worktree /w\nHEAD abc\nbranch refs/remotes/origin/x\n",);
    expect(entries[0]?.branch,).toBe("refs/remotes/origin/x",);
  });

  it("skips stanzas without a worktree line and does not let them claim master", () => {
    const entries = parseWorktreePorcelain("HEAD abc\nbranch refs/heads/x\n\nworktree /ok\nHEAD def\n",);
    expect(entries,).toHaveLength(1,);
    expect(entries[0]?.path,).toBe("/ok",);
    expect(entries[0]?.isMaster,).toBe(true,);
  });

  it("returns an empty list for empty input", () => {
    expect(parseWorktreePorcelain("",),).toEqual([],);
  });
});

describe("worktreeBasename", () => {
  it("returns the last segment for POSIX and Windows paths", () => {
    expect(worktreeBasename("/repo/tree/wt",),).toBe("wt",);
    expect(worktreeBasename("C:\\repo\\tree\\wt\\",),).toBe("wt",);
    expect(worktreeBasename("/",),).toBe("",);
  });
});

describe("isUnderConfiguredTreeDir", () => {
  it("requires a strict descendant of the configured tree dir", () => {
    expect(isUnderConfiguredTreeDir("/repo", "/repo/tree/wt",),).toBe(true,);
    expect(isUnderConfiguredTreeDir("/repo", "/repo/tree/a/b",),).toBe(true,);
    expect(isUnderConfiguredTreeDir("/repo", "/repo/tree",),).toBe(false,);
    expect(isUnderConfiguredTreeDir("/repo", "/repo/tree2/wt",),).toBe(false,);
    expect(isUnderConfiguredTreeDir("/repo", "/repo/other/wt",),).toBe(false,);
  });

  it("honours a custom tree dir, nested tree dir, and separator", () => {
    expect(isUnderConfiguredTreeDir("C:\\repo", "C:\\repo\\work\\trees\\wt", "work/trees", "\\",),).toBe(true,);
    expect(isUnderConfiguredTreeDir("C:\\repo", "C:\\repo\\work\\trees2\\wt", "work/trees", "\\",),).toBe(false,);
  });
});

describe("isValidWorktreeRoot", () => {
  it("rejects the canonical repo root even when registered", () => {
    expect(isValidWorktreeRoot({ canonicalRepoRoot: "/repo", root: "/repo", registered: true, },),).toBe(false,);
  });

  it("accepts any registered non-master worktree", () => {
    expect(isValidWorktreeRoot({ canonicalRepoRoot: "/repo", root: "/elsewhere/wt", registered: true, },),).toBe(true,);
  });

  it("accepts unregistered candidates only when strictly under the tree dir", () => {
    expect(isValidWorktreeRoot({ canonicalRepoRoot: "/repo", root: "/repo/tree/wt", registered: false, },),).toBe(
      true,
    );

    expect(isValidWorktreeRoot({ canonicalRepoRoot: "/repo", root: "/repo/tree", registered: false, },),).toBe(false,);
    expect(isValidWorktreeRoot({ canonicalRepoRoot: "/repo", root: "/repo/tree2/wt", registered: false, },),).toBe(
      false,
    );

    expect(isValidWorktreeRoot({ canonicalRepoRoot: "/repo", root: "/elsewhere/wt", registered: false, },),).toBe(
      false,
    );
  });
});
