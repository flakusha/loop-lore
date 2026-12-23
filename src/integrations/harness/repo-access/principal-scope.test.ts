// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// repo-access/principal-scope.test.ts — the per-kind root resolution matrix.
//
// Resource contract (parallel-safe): the detector is replaced with a seam
// pointing at a unique mkdtemp directory (never the real repo), and every
// file/systemd-free assertion runs against paths under that temp root; the
// directory is removed in afterEach. No ports, no env, no sleeps.
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { PathOutsideScopeError, } from "../../../harness/worktree-scope";
import { principalKind, } from "../../../middleware/principal-kind";
import { appTmpRoot, } from "../../../test-utils/tmp-root";
import { assertParamsWithinPrincipalScope, } from "./principal-guard";
import {
  isTurnWorktreeRef,
  isUnderCanonicalTreeDir,
  isUnderTreeDir,
  type RepoAccessPrincipal,
  resolveScopeRoot,
  resolveTurnWorktreeRoot,
  setRepoScopeRootDetectorForTests,
  setTurnWorktreeListerForTests,
} from "./principal-scope";

// repo-access/principal-scope.test.ts — the per-kind root resolution matrix.
//
// Resource contract (parallel-safe): the detector is replaced with a seam
// pointing at a unique mkdtemp directory (never the real repo), and every
// file/systemd-free assertion runs against paths under that temp root; the
// directory is removed in afterEach. No ports, no env, no sleeps.

let repoRoot: string;
/** Isolated git repo created by the turn-worktree tests; reaped after each. */
let turnRepo: string | undefined;
/** Repo roots whose lister override this file installed. */
const listerRoots: string[] = [];

beforeEach(async () => {
  repoRoot = await mkdtemp(join(tmpdir(), "rsi-scope-",),);
  await mkdir(join(repoRoot, "tree", "agent-1",), { recursive: true, },);
  await mkdir(join(repoRoot, "src",), { recursive: true, },);
  agent = {
    kind: principalKind("external-agent",),
    userId: "agent-1",
    agentWorktree: join(repoRoot, "tree", "agent-1",),
  };

  setRepoScopeRootDetectorForTests(() => repoRoot);
},);

afterEach(async () => {
  setRepoScopeRootDetectorForTests(null,);
  await rm(repoRoot, { recursive: true, force: true, },);
  for (const root of listerRoots.splice(0, listerRoots.length,)) {
    setTurnWorktreeListerForTests(null, root,);
  }

  if (turnRepo) {
    await rm(turnRepo, { recursive: true, force: true, },);
    turnRepo = undefined;
  }
},);

const internal: RepoAccessPrincipal = { kind: principalKind("internal-service",), userId: "svc-1", };
/** Built per test in beforeEach — the worktree path depends on the temp root. */
let agent: RepoAccessPrincipal;

describe("isUnderTreeDir — separator-parameterised tree/ confinement", () => {
  it("admits a Windows-style pair and denies a sibling outside tree\\", () => {
    expect(isUnderTreeDir("C:\\repo", "C:\\repo\\tree\\agent-1", "\\",),).toBe(true,);
    expect(isUnderTreeDir("C:\\repo", "C:\\repo\\src", "\\",),).toBe(false,);
    expect(isUnderTreeDir("C:\\repo", "C:\\repo\\treefoo", "\\",),).toBe(false,);
  });

  it("keeps the POSIX deny semantics unchanged", () => {
    expect(isUnderTreeDir("/repo", "/repo/tree/agent-1", "/",),).toBe(true,);
    expect(isUnderTreeDir("/repo", "/repo/src", "/",),).toBe(false,);
    expect(isUnderTreeDir("/repo", "/repo/treefoo/agent-1", "/",),).toBe(false,);
    expect(isUnderTreeDir("/repo", "/repo", "/",),).toBe(false,);
  });
});

describe("resolveScopeRoot — per-kind matrix", () => {
  it("internal-service resolves the repo worktree root", async () => {
    const r = await resolveScopeRoot(internal,);
    expect(r,).toEqual({ ok: true, root: repoRoot, basis: "repo-root", },);
  });

  it("internal-service denies when git detection fails (no cwd fallback)", async () => {
    setRepoScopeRootDetectorForTests(() => "");
    const r = await resolveScopeRoot(internal,);
    expect(r.ok,).toBe(false,);
    expect(r.ok === false && r.code,).toBe("root_unresolved",);
  });

  it("internal-service memoizes the detected root until the detector seam resets", async () => {
    let first = 0;
    setRepoScopeRootDetectorForTests(() => {
      first += 1;
      return repoRoot;
    },);

    const a = await resolveScopeRoot(internal,);
    const b = await resolveScopeRoot(internal,);
    expect(a.ok,).toBe(true,);
    expect(b.ok,).toBe(true,);

    expect(first,).toBe(1,);

    // Re-arming the seam is the reset: the next resolution detects again
    // instead of replaying the memoized root.
    let second = 0;
    setRepoScopeRootDetectorForTests(() => {
      second += 1;
      return repoRoot;
    },);

    const c = await resolveScopeRoot(internal,);
    expect(c.ok,).toBe(true,);

    expect(second,).toBe(1,);
    expect(first,).toBe(1,);
  });

  it("user principals pass through the explicit root (until project spaces)", async () => {
    const explicit = join(repoRoot, "src",);
    const r = await resolveScopeRoot({ kind: principalKind("user",), userId: "u-1", }, explicit,);
    expect(r,).toEqual({ ok: true, root: explicit, basis: "explicit", },);
  });

  it("user principals deny without an explicit root", async () => {
    const r = await resolveScopeRoot({ kind: principalKind("user",), userId: "u-1", },);
    expect(r.ok,).toBe(false,);
    expect(r.ok === false && r.code,).toBe("root_required",);
  });

  it("user-worktree behaves like user (pass-through-until-spaces)", async () => {
    const r = await resolveScopeRoot({ kind: principalKind("user-worktree",), userId: "u-1", },);
    expect(r.ok,).toBe(false,);
    expect(r.ok === false && r.code,).toBe("root_required",);
  });

  it("external-agent resolves inside its assigned tree/ worktree", async () => {
    const r = await resolveScopeRoot(agent,);
    expect(r.ok,).toBe(true,);
    expect(r.ok === true && r.basis,).toBe("agent-worktree",);
    expect(r.ok === true && r.root.startsWith(`${repoRoot}/tree/`,),).toBe(true,);
  });

  it("external-agent denies when no worktree was assigned server-side", async () => {
    const r = await resolveScopeRoot({ kind: principalKind("external-agent",), userId: "agent-2", },);
    expect(r.ok,).toBe(false,);
    expect(r.ok === false && r.code,).toBe("agent_worktree_required",);
  });

  it("external-agent denies an assigned path outside tree/ (src/ is not agent land)", async () => {
    const r = await resolveScopeRoot({
      kind: principalKind("external-agent",),
      userId: "agent-3",
      agentWorktree: join(repoRoot, "src",),
    },);

    expect(r.ok,).toBe(false,);
    expect(r.ok === false && r.code,).toBe("agent_worktree_invalid",);
  });

  it("external-agent admits a porcelain-registered sibling-placement worktree", async () => {
    const sibling = await mkdtemp(join(appTmpRoot("harness",), "agent-sibling-",),);
    try {
      listerRoots.push(repoRoot,);
      setTurnWorktreeListerForTests(() =>
        [
          `worktree ${repoRoot}`,
          "HEAD abc",
          "branch refs/heads/main-checkout",
          "",
          `worktree ${sibling}`,
          "HEAD abc",
          "branch refs/heads/agent-sibling",
          "",
        ].join("\n",), repoRoot,);

      const r = await resolveScopeRoot({
        kind: principalKind("external-agent",),
        userId: "agent-sib",
        agentWorktree: sibling,
      },);

      expect(r.ok,).toBe(true,);
      expect(r.ok === true && r.basis,).toBe("agent-worktree",);
      expect(r.ok === true && r.root,).toBe(await realpath(sibling,),);
    } finally {
      await rm(sibling, { recursive: true, force: true, },);
    }
  });

  it("external-agent denies an unregistered absolute sibling path", async () => {
    const sibling = await mkdtemp(join(appTmpRoot("harness",), "agent-unregistered-",),);
    try {
      const r = await resolveScopeRoot({
        kind: principalKind("external-agent",),
        userId: "agent-ghost",
        agentWorktree: sibling,
      },);

      expect(r.ok,).toBe(false,);
      expect(r.ok === false && r.code,).toBe("agent_worktree_invalid",);
    } finally {
      await rm(sibling, { recursive: true, force: true, },);
    }
  });

  it("external-agent denies an escaping worktree path", async () => {
    const r = await resolveScopeRoot({
      kind: principalKind("external-agent",),
      userId: "agent-4",
      agentWorktree: join(repoRoot, "tree", "..", "..",),
    },);

    expect(r.ok,).toBe(false,);
    expect(r.ok === false && r.code,).toBe("agent_worktree_invalid",);
  });

  it("external-agent denies a symlink pointing outside tree/ (realpath-safe)", async () => {
    const outside = await mkdtemp(join(tmpdir(), "rsi-outside-",),);
    try {
      await writeFile(join(outside, "leak.txt",), "secret",);
      const link = join(repoRoot, "tree", "agent-link",);
      await symlink(outside, link,);
      const r = await resolveScopeRoot({
        kind: principalKind("external-agent",),
        userId: "agent-5",
        agentWorktree: link,
      },);

      expect(r.ok,).toBe(false,);
      expect(r.ok === false && r.code,).toBe("agent_worktree_invalid",);
    } finally {
      await rm(outside, { recursive: true, force: true, },);
    }
  });

  it("FAILS CLOSED on a kind outside the vocabulary (never resolves a root)", async () => {
    // The brand is compile-time only, so a value that escaped the mint (a
    // hand-built principal, a stale persisted kind) must still be refused
    // rather than falling through to a resolved scope root.
    const rogue = { kind: "rogue-kind", userId: "u-rogue", } as unknown as RepoAccessPrincipal;
    const r = await resolveScopeRoot(rogue,);

    expect(r.ok,).toBe(false,);
    expect(r.ok === false && r.code,).toBe("root_unresolved",);
  });
});

describe("assertParamsWithinPrincipalScope — trust boundary", () => {
  it("guards path params against the kind-resolved root", async () => {
    const inside = join(repoRoot, "tree", "agent-1", "patch.diff",);
    const r = await assertParamsWithinPrincipalScope({
      toolName: "probe",
      principal: agent,
      params: { path: inside, },
    },);

    expect(r.ok,).toBe(true,);
  });

  it("throws PathOutsideScopeError when a path escapes the resolved root", async () => {
    await expect(
      assertParamsWithinPrincipalScope({
        toolName: "probe",
        principal: agent,
        params: { path: join(repoRoot, "src", "secret.ts",), },
      },),
    ).rejects.toBeInstanceOf(PathOutsideScopeError,);
  });

  it("a param-supplied principal is IGNORED (the AC)", async () => {
    // The body claims internal-service and demands repo-root access, but the
    // SERVER-resolved principal is an agent confined to its worktree: the
    // guard must resolve the agent root and throw on the escape.
    await expect(
      assertParamsWithinPrincipalScope({
        toolName: "probe",
        principal: agent,
        params: {
          principal: { kind: principalKind("internal-service",), userId: "svc-1", },
          path: join(repoRoot, "src", "secret.ts",),
        },
      },),
    ).rejects.toBeInstanceOf(PathOutsideScopeError,);
  });

  it("external-agent cannot reach ANOTHER agent's worktree (cross-agent isolation)", async () => {
    await mkdir(join(repoRoot, "tree", "agent-2",), { recursive: true, },);
    await writeFile(join(repoRoot, "tree", "agent-2", "secret.diff",), "other agent",);
    await expect(
      assertParamsWithinPrincipalScope({
        toolName: "probe",
        principal: agent,
        params: { path: join(repoRoot, "tree", "agent-2", "secret.diff",), },
      },),
    ).rejects.toBeInstanceOf(PathOutsideScopeError,);
  });

  it("returns the typed root refusal instead of guarding when the root itself is denied", async () => {
    const r = await assertParamsWithinPrincipalScope({
      toolName: "probe",
      principal: { kind: principalKind("user",), userId: "u-2", },
      params: { path: "anywhere", },
    },);

    expect(r.ok,).toBe(false,);
    expect(r.ok === false && r.code,).toBe("root_required",);
  });

  /** A temp repo root with one worktree and a canned `worktree list` answer. */
  async function wireWorktreeFixture(
    branch: string,
    options: { outside?: boolean; failList?: boolean } = {},
  ): Promise<{ repoRoot: string; worktree: string }> {
    const repoRoot = await mkdtemp(join(appTmpRoot("harness",), "turn-wt-",),);
    turnRepo = repoRoot;
    const worktree = options.outside
      ? join(repoRoot, "outside", branch,)
      : join(repoRoot, "tree", branch,);

    await mkdir(worktree, { recursive: true, },);
    listerRoots.push(repoRoot,);
    setTurnWorktreeListerForTests(() => {
      if (options.failList) { throw new Error("git unavailable",); }
      return [
        `worktree ${repoRoot}`,
        "HEAD abc",
        "branch refs/heads/main-checkout",
        "",
        `worktree ${worktree}`,
        "HEAD abc",
        `branch refs/heads/${branch}`,
        "",
      ].join("\n",);
    }, repoRoot,);

    return { repoRoot, worktree: await realpath(worktree,), };
  }

  /** The harness service principal; no caller-supplied path or credential. */
  const service = { kind: principalKind("internal-service",), userId: "svc", };

  describe("resolveTurnWorktreeRoot — worktree ref resolver", () => {
    it("resolves a branch ref to the canonical tree/ root", async () => {
      const { repoRoot, worktree, } = await wireWorktreeFixture("turn-ok",);
      const result = await resolveTurnWorktreeRoot({ principal: service, worktreeRef: "turn-ok", repoRoot, },);
      expect(result,).toEqual({ ok: true, root: worktree, branch: "turn-ok", },);
    });

    it("refuses traversal, separators and absolute paths before touching git", async () => {
      const { repoRoot, } = await wireWorktreeFixture("turn-safe",);
      for (const ref of ["../turn-safe", "tree/turn-safe", "/etc", "..", "", "-bad",]) {
        const result = await resolveTurnWorktreeRoot({ principal: service, worktreeRef: ref, repoRoot, },);
        expect(result.ok,).toBe(false,);
        expect(result.ok === false && result.code,).toBe("worktree_ref_invalid",);
      }
    });

    it("refuses an unknown ref (worktree_not_found)", async () => {
      const { repoRoot, } = await wireWorktreeFixture("turn-known",);
      const result = await resolveTurnWorktreeRoot({ principal: service, worktreeRef: "turn-missing", repoRoot, },);
      expect(result.ok,).toBe(false,);
      expect(result.ok === false && result.code,).toBe("worktree_not_found",);
    });

    it("accepts a porcelain-registered worktree outside tree/ (sibling placement)", async () => {
      const { repoRoot, worktree, } = await wireWorktreeFixture("turn-outside", { outside: true, },);
      const result = await resolveTurnWorktreeRoot({ principal: service, worktreeRef: "turn-outside", repoRoot, },);
      expect(result,).toEqual({ ok: true, root: worktree, branch: "turn-outside", },);
    });

    it("refuses a worktree path that porcelain never registered", async () => {
      const root = await mkdtemp(join(appTmpRoot("harness",), "turn-unregistered-",),);
      turnRepo = root;
      await mkdir(join(root, "outside", "turn-ghost",), { recursive: true, },);
      listerRoots.push(root,);
      setTurnWorktreeListerForTests(() =>
        [
          `worktree ${root}`,
          "HEAD abc",
          "branch refs/heads/main-checkout",
          "",
        ].join("\n",), root,);

      const result = await resolveTurnWorktreeRoot({ principal: service, worktreeRef: "turn-ghost", repoRoot: root, },);
      expect(result.ok,).toBe(false,);
      expect(result.ok === false && result.code,).toBe("worktree_not_found",);
    });

    it("denies an agent crossing into another principal's worktree", async () => {
      const { repoRoot, worktree, } = await wireWorktreeFixture("turn-private",);
      const result = await resolveTurnWorktreeRoot({
        principal: {
          kind: principalKind("external-agent",),
          userId: "agent",
          agentWorktree: join(repoRoot, "tree", "other",),
        },
        worktreeRef: "turn-private",
        repoRoot,
      },);

      expect(result.ok,).toBe(false,);
      expect(result.ok === false && result.code,).toBe("worktree_denied",);
      expect(worktree,).toContain("turn-private",);
    });

    it("allows an agent inside its explicitly assigned worktree", async () => {
      const { repoRoot, worktree, } = await wireWorktreeFixture("turn-agent",);
      const result = await resolveTurnWorktreeRoot({
        principal: { kind: principalKind("external-agent",), userId: "agent", agentWorktree: worktree, },
        worktreeRef: "turn-agent",
        repoRoot,
      },);

      expect(result,).toEqual({ ok: true, root: worktree, branch: "turn-agent", },);
    });

    it("fails closed for an unknown principal kind", async () => {
      const { repoRoot, } = await wireWorktreeFixture("turn-rogue",);
      const result = await resolveTurnWorktreeRoot({
        principal: { kind: "rogue-kind", userId: "x", } as unknown as RepoAccessPrincipal,
        worktreeRef: "turn-rogue",
        repoRoot,
      },);

      expect(result.ok,).toBe(false,);
      expect(result.ok === false && result.code,).toBe("worktree_denied",);
    });

    it("denies a repo root where git cannot list worktrees", async () => {
      const root = appTmpRoot("harness",);
      listerRoots.push(root,);
      setTurnWorktreeListerForTests(() => {
        throw new Error("git unavailable",);
      }, root,);

      const result = await resolveTurnWorktreeRoot({
        principal: service,
        worktreeRef: "turn-ok",
        repoRoot: root,
      },);

      expect(result.ok,).toBe(false,);
      expect(result.ok === false && result.code,).toBe("repo_root_unresolved",);
    });
  });
});

describe("isTurnWorktreeRef", () => {
  it("accepts bare single-segment refs and rejects paths and non-strings", () => {
    expect(isTurnWorktreeRef("turn-ok",),).toBe(true,);
    expect(isTurnWorktreeRef("agent-1",),).toBe(true,);
    expect(isTurnWorktreeRef("tree/agent-1",),).toBe(false,);
    expect(isTurnWorktreeRef("../escape",),).toBe(false,);
    expect(isTurnWorktreeRef("",),).toBe(false,);
    expect(isTurnWorktreeRef(null,),).toBe(false,);
    expect(isTurnWorktreeRef(42,),).toBe(false,);
  });
});

describe("isUnderCanonicalTreeDir — platform separator", () => {
  it("admits a Windows realpath pair and denies a sibling outside tree\\", () => {
    expect(isUnderCanonicalTreeDir("C:\\repo", "C:\\repo\\tree\\wt", "\\",),).toBe(true,);
    expect(isUnderCanonicalTreeDir("C:\\repo", "C:\\repo\\outside\\wt", "\\",),).toBe(false,);
  });

  it("keeps the POSIX deny semantics unchanged", () => {
    expect(isUnderCanonicalTreeDir("/repo", "/repo/tree/wt", "/",),).toBe(true,);
    expect(isUnderCanonicalTreeDir("/repo", "/repo/outside/wt", "/",),).toBe(false,);
    expect(isUnderCanonicalTreeDir("/repo", "/repo/tree", "/",),).toBe(false,);
    expect(isUnderCanonicalTreeDir("/repo", "/repo/treex/wt", "/",),).toBe(false,);
  });
});
