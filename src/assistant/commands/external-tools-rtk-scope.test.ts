// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Enforcement test: unscoped `/rtk` (no `--worktree`, no principal) refuses
 * out-of-root paths through the REAL `executePluginTool` and
 * `assertParamsWithinScope` chain before the `rtk_run` handler runs. Only the
 * `rtk_run` ToolDefinition is stubbed (no `rtk` binary dependency); the
 * executor, the scope guard and the command factory are the production ones.
 *
 * Parallel-safe: per-test mkdtemp fixtures under the OS temp dir (outside —
 * the fixtures must be genuinely outside the tree) and under the checkout's
 * gitignored scratch dir (in-root), removed in afterEach; scope-root detector
 * pinned via `setScopeRootDetectorForTests` + `resetScopeRootForTests`.
 * Fixtures never point at real system secrets.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, relative, } from "node:path";
import { RTK_RUN, } from "../../harness/external-tools";
import {
  resetScopeRootForTests,
  setScopeRootDetectorForTests,
} from "../../harness/worktree-scope";
import type { ToolDefinition, } from "../../plugins/types";
import { createExternalToolCommands, } from "./external-tools";
import type { CommandContext, } from "./registry";

describe("unscoped /rtk host-read refusal through executePluginTool", () => {
  const repoRoot = process.cwd();
  let root = "";
  let outside = "";
  let handlerRan = false;
  let seenParams: Record<string, unknown> | null = null;

  const rtkTool: ToolDefinition = {
    name: RTK_RUN,
    description: "stub rtk_run",
    parameters: {},
    handler: async (params,) => {
      handlerRan = true;
      seenParams = params;
      return { content: "handler-ran", };
    },
  };

  beforeEach(() => {
    // Worktrees may not carry the gitignored scratch dir yet.
    mkdirSync(join(repoRoot, ".tmp",), { recursive: true, },);
    root = mkdtempSync(join(repoRoot, ".tmp", "rtk-scope-in-",),);
    outside = mkdtempSync(join(tmpdir(), "rtk-scope-out-",),);
    handlerRan = false;
    seenParams = null;
    // Pin the detected scope root so every unscoped call is judged against
    // this checkout's root regardless of where bun test was launched.
    setScopeRootDetectorForTests(() => repoRoot);
    resetScopeRootForTests();
  },);

  afterEach(() => {
    setScopeRootDetectorForTests(null,);
    resetScopeRootForTests();
    rmSync(root, { recursive: true, force: true, },);
    rmSync(outside, { recursive: true, force: true, },);
  },);

  /** Factory wired with the REAL executor; only `rtk_run` is stubbed. */
  function commands() {
    return createExternalToolCommands({ enabled: () => true, rtkTool, },).rtk;
  }

  const ctx: CommandContext = { chatId: "chat-scope-1", };

  test("read of an absolute outside file is refused before the handler runs", async () => {
    const outsideFile = join(outside, "secret.txt",);
    writeFileSync(outsideFile, "outside",);

    const result = await commands()(["read", outsideFile,], ctx,);

    expect(result.systemMessage,).toContain("outside the worktree scope root",);
    expect(result.systemMessage,).toContain("rtk read failed",);
    expect(handlerRan,).toBe(false,);
  });

  test("ls of an absolute outside dir is refused before the handler runs", async () => {
    const result = await commands()(["ls", outside,], ctx,);

    expect(result.systemMessage,).toContain("outside the worktree scope root",);
    expect(handlerRan,).toBe(false,);
  });

  test("grep with an outside file argument is refused before the handler runs", async () => {
    const outsideFile = join(outside, "needle.txt",);
    writeFileSync(outsideFile, "needle\n",);

    const result = await commands()(["grep", "needle", outsideFile,], ctx,);

    expect(result.systemMessage,).toContain("outside the worktree scope root",);
    expect(handlerRan,).toBe(false,);
  });

  test("find rooted outside is refused before the handler runs", async () => {
    const result = await commands()(["find", outside,], ctx,);

    expect(result.systemMessage,).toContain("outside the worktree scope root",);
    expect(handlerRan,).toBe(false,);
  });

  test("a ../ traversal escaping the repo root is refused before the handler runs", async () => {
    const outsideFile = join(outside, "escaped.txt",);
    writeFileSync(outsideFile, "outside",);
    // A relative path from the repo root to the outside fixture: a pure
    // `../` traversal that resolves outside the scope root.
    const traversal = relative(repoRoot, outsideFile,);

    const result = await commands()(["read", traversal,], ctx,);

    expect(traversal.startsWith("..",),).toBe(true,);
    expect(result.systemMessage,).toContain("outside the worktree scope root",);
    expect(handlerRan,).toBe(false,);
  });

  test("a symlink inside the repo pointing outside is refused (realpath followed)", async () => {
    const outsideFile = join(outside, "linked.txt",);
    writeFileSync(outsideFile, "outside",);
    const link = join(root, "sneaky-link",);
    symlinkSync(outsideFile, link,);

    const result = await commands()(["read", link,], ctx,);

    expect(result.systemMessage,).toContain("outside the worktree scope root",);
    expect(handlerRan,).toBe(false,);
  });

  test("an in-root path reaches the stubbed handler with the expected args", async () => {
    const inFile = join(root, "in.txt",);
    writeFileSync(inFile, "inside",);

    const result = await commands()(["read", inFile,], ctx,);

    expect(result.systemMessage,).toContain("handler-ran",);
    expect(handlerRan,).toBe(true,);
    expect(seenParams,).toEqual({ argv: ["read", inFile,], },);
  });

  test("scope-root detection failure fails closed before the handler runs", async () => {
    setScopeRootDetectorForTests(() => "");
    resetScopeRootForTests();

    const result = await commands()(["read", join(root, "in.txt",),], ctx,);

    expect(result.systemMessage,).toContain("rtk read failed",);
    expect(result.systemMessage,).not.toContain("handler-ran",);
    expect(handlerRan,).toBe(false,);
  });
});
