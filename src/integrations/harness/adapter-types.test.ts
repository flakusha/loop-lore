// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import {
  adapterFactoryOptions,
  HarnessAcpError,
  mcpBudgetTool,
  PermissionAskGoneError,
  PermissionDecisionRefusedError,
  type ThreadSpawnScope,
} from "./adapter-types";

const SCOPE: ThreadSpawnScope = {
  threadId: "thread-1",
  userId: "user-1",
  root: "/work/thread-1",
  env: {},
};

describe("adapterFactoryOptions", () => {
  test("empty input yields undefined so factories keep their defaults", () => {
    expect(adapterFactoryOptions({ scope: null, worktreeRoot: undefined, countRequest: undefined, },),).toBeUndefined();
  });

  test("thread scope wins over the worktree root and carries the scope itself", () => {
    expect(adapterFactoryOptions({ scope: SCOPE, worktreeRoot: "/work/tree", countRequest: undefined, },),).toEqual({
      cwd: "/work/thread-1",
      thread: SCOPE,
    },);
  });

  test("worktree root alone becomes cwd; a budget counter is merged in either case", () => {
    const counter = (_tool: string,): string | null => null;

    expect(adapterFactoryOptions({ scope: null, worktreeRoot: "/work/tree", countRequest: undefined, },),).toEqual({
      cwd: "/work/tree",
    },);

    expect(adapterFactoryOptions({ scope: SCOPE, worktreeRoot: undefined, countRequest: counter, },),).toEqual({
      cwd: "/work/thread-1",
      thread: SCOPE,
      countRequest: counter,
    },);

    // A counter alone must still produce options, never the empty-undefined case.
    expect(adapterFactoryOptions({ scope: null, worktreeRoot: undefined, countRequest: counter, },),).toEqual({
      countRequest: counter,
    },);
  });
});

describe("mcpBudgetTool", () => {
  test("known wire methods map to stable short unit names", () => {
    expect(mcpBudgetTool("mcp/list_tools",),).toBe("mcp_list",);
    expect(mcpBudgetTool("mcp/call_tool",),).toBe("mcp_call",);
    expect(mcpBudgetTool("mcp/ping",),).toBe("mcp_ping",);
  });

  test("unknown methods keep their wire name so they are still counted", () => {
    expect(mcpBudgetTool("mcp/read_resource",),).toBe("mcp/read_resource",);
    expect(mcpBudgetTool("fs/read_text_file",),).toBe("fs/read_text_file",);
  });
});

describe("permission error hierarchy", () => {
  test("a refused decision is an ask-gone error carrying the wire answer", () => {
    const answer = { outcome: "cancelled", } as const;
    const error = new PermissionDecisionRefusedError(answer,);

    expect(error,).toBeInstanceOf(PermissionAskGoneError,);
    expect(error,).toBeInstanceOf(HarnessAcpError,);
    expect(error.name,).toBe("PermissionDecisionRefusedError",);
    expect(error.kind,).toBe("session",);
    expect(error.answer,).toEqual(answer,);
    expect(error.message,).toContain("refused",);
  });

  test("HarnessAcpError preserves kind, cause and side-effect counts only", () => {
    const cause = new Error("boom",);
    const error = new HarnessAcpError("prompt", "turn failed", {
      cause,
      sideEffects: { toolCalls: 2, toolResults: 1, },
    },);

    expect(error.kind,).toBe("prompt",);
    expect(error.cause,).toBe(cause,);
    expect(error.sideEffects,).toEqual({ toolCalls: 2, toolResults: 1, },);
    expect(new PermissionAskGoneError().message,).toBe("no pending permission request",);
  });
});
