// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Enforcement test: `executePluginTool` guards path-bearing arguments against
 * the harness worktree scope (`src/harness/worktree-scope.ts`). Parallel-safe:
 * per-test tmpdir fixtures with afterEach cleanup.
 *
 * Resource contract: per-test mkdtemp dirs under `.tmp` + tmpdir (removed in
 * afterEach) and a private in-memory DB from `createTestDb()` (created only
 * in the escalation test, destroyed in afterEach, never installed as the
 * process-global override) — no ports, no fixed paths, no shared globals.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { resetScopeRootForTests, setScopeRootDetectorForTests, } from "../../../../src/harness/worktree-scope";
import { createTestDb, type TestDb, } from "../../../../src/test-utils/create-test-db";
import { principalKind, } from "../../../../src/middleware/principal-kind";
import { executePluginTool, } from "./tool-executor";
import type { ToolDefinition, ToolExecutionContext, } from "./types";

describe("executePluginTool worktree scope guard", () => {
  let root = "";
  let outside = "";
  let fixture: TestDb | null = null;

  beforeEach(() => {
    root = mkdtempSync(join(process.cwd(), ".tmp", "executor-scope-",),);
    outside = mkdtempSync(join(tmpdir(), "executor-out-",),);
  },);

  afterEach(async () => {
    // Destroy the fixture DB before dropping the reference — a leaked
    // in-memory handle otherwise survives the test on failure paths too.
    if (fixture) { await fixture.db.destroy(); }
    fixture = null;
    rmSync(root, { recursive: true, force: true, },);
    rmSync(outside, { recursive: true, force: true, },);
  },);

  test("an outside-scope path arg is refused before the handler runs", async () => {
    const outsideFile = join(outside, "x.txt",);
    let handlerRan = false;
    const tool: ToolDefinition = {
      name: "snoop",
      description: "d",
      parameters: {},
      handler: async () => {
        handlerRan = true;
        return { content: "ran", };
      },
    };

    const result = await executePluginTool(tool, { path: outsideFile, },);

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("resolves outside the worktree scope root",);
    expect(result.content,).toContain("requestRootChange",);
    expect(handlerRan,).toBe(false,);
  },);

  test("an outside path under a non-path key is refused before the handler runs", async () => {
    const outsideFile = join(outside, "nested.txt",);
    let handlerRan = false;
    const tool: ToolDefinition = {
      name: "snoop-nested",
      description: "d",
      parameters: {},
      handler: async () => {
        handlerRan = true;
        return { content: "ran", };
      },
    };

    const result = await executePluginTool(tool, { note: outsideFile, nested: { text: outsideFile, }, },);

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("resolves outside the worktree scope root",);
    expect(handlerRan,).toBe(false,);
  });

  test("an inside-scope path arg reaches the handler untouched", async () => {
    writeFileSync(join(root, "in.txt",), "x",);
    const seen: Record<string, unknown> = {};
    const tool: ToolDefinition = {
      name: "reader",
      description: "d",
      parameters: {},
      handler: async (params) => {
        Object.assign(seen, params,);
        return { content: "ran", };
      },
    };

    const result = await executePluginTool(tool, { path: join(root, "in.txt",), },);

    expect(result.isError,).toBeUndefined();
    expect(seen["path"],).toBe(join(root, "in.txt",),);
  },);

  test("requestRootChange escalation lets the handler run and logs", async () => {
    const outsideFile = join(outside, "escalated.txt",);
    let handlerRan = false;
    const tool: ToolDefinition = {
      name: "writer",
      description: "d",
      parameters: {},
      handler: async () => {
        handlerRan = true;
        return { content: "ran", };
      },
    };

    fixture = await createTestDb();
    const ctx: ToolExecutionContext = {
      db: fixture.db,
      actorId: "actor-1",
      chatId: "chat-1",
      requestRootChange: true,
    };

    const result = await executePluginTool(tool, { file: outsideFile, }, ctx,);

    expect(result.isError,).toBeUndefined();
    expect(handlerRan,).toBe(true,);
  },);

  test("a server-resolved principal confines paths to its root", async () => {
    const outsideFile = join(outside, "principal.txt",);
    let handlerRan = false;
    const tool: ToolDefinition = {
      name: "principal-writer",
      description: "d",
      parameters: {},
      handler: async () => {
        handlerRan = true;
        return { content: "ran", };
      },
    };
    fixture = await createTestDb();
    const ctx: ToolExecutionContext = {
      db: fixture.db,
      actorId: "actor-1",
      chatId: "chat-1",
      scope: { cwd: root, root, env: {}, },
      principal: { kind: principalKind("user",), userId: "u1", },
    };

    // A param-supplied principal is inert data: the context principal decides.
    const result = await executePluginTool(
      tool,
      { path: outsideFile, principal: { kind: "internal-service", }, },
      ctx,
    );

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("resolves outside the worktree scope root",);
    expect(handlerRan,).toBe(false,);
  },);

  test("a principal admitting an inside path reaches the handler", async () => {
    writeFileSync(join(root, "principal-in.txt",), "x",);
    let handlerRan = false;
    const tool: ToolDefinition = {
      name: "principal-reader",
      description: "d",
      parameters: {},
      handler: async () => {
        handlerRan = true;
        return { content: "ran", };
      },
    };
    fixture = await createTestDb();
    const ctx: ToolExecutionContext = {
      db: fixture.db,
      actorId: "actor-1",
      chatId: "chat-1",
      scope: { cwd: root, root, env: {}, },
      principal: { kind: principalKind("user",), userId: "u1", },
    };

    const result = await executePluginTool(tool, { path: join(root, "principal-in.txt",), }, ctx,);

    expect(result.isError,).toBeUndefined();
    expect(handlerRan,).toBe(true,);
  },);
});

describe("executePluginTool scope root", () => {
  let base = "";

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "executor-scope-base-",),);
    mkdirSync(join(base, "tree", "a",), { recursive: true, },);
    mkdirSync(join(base, "tree", "b",), { recursive: true, },);
    writeFileSync(join(base, "tree", "b", "x",), "secret",);
    // The detected root stands in for the checkout that HOLDS every
    // worktree; the caller own root is one worktree inside it.
    setScopeRootDetectorForTests(() => base,);
    // Drop any memoized detection so the seam above is the one that answers.
    resetScopeRootForTests();
  },);

  afterEach(() => {
    setScopeRootDetectorForTests(null,);
    resetScopeRootForTests();
    rmSync(base, { recursive: true, force: true, },);
  },);

  const scopedReader = (): { tool: ToolDefinition; ran: () => boolean; } => {
    let ran = false;
    const tool: ToolDefinition = {
      name: "scoped-reader",
      description: "d",
      parameters: {},
      handler: async () => {
        ran = true;
        return { content: "ran", };
      },
    };

    return { tool, ran: () => ran, };
  };

  test("a relative path outside the caller own scope root is refused", async () => {
    const scope = { cwd: join(base, "tree", "a",), root: join(base, "tree", "a",), env: {}, };
    const ctx = { scope, } as unknown as ToolExecutionContext;
    const { tool, ran, } = scopedReader();

    const result = await executePluginTool(tool, { argv: ["read", "../b/x",], }, ctx,);

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("outside the worktree scope root",);
    expect(ran(),).toBe(false,);
  },);

  test("a sibling path inside the detected root but outside the scope root is refused", async () => {
    const scope = { cwd: join(base, "tree", "a",), root: join(base, "tree", "a",), env: {}, };
    const ctx = { scope, } as unknown as ToolExecutionContext;
    const { tool, ran, } = scopedReader();

    const result = await executePluginTool(tool, { argv: ["read", join(base, "tree", "b", "x",),], }, ctx,);

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("outside the worktree scope root",);
    expect(ran(),).toBe(false,);
  },);
});
