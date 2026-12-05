// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { AstGrepExecution, AstGrepExecutionResult, } from "./ast-grep-cli";
import {
  AST_GREP_REWRITE,
  AST_GREP_SEARCH,
  astGrepRewriteTool,
  astGrepSearchTool,
  createAstGrepRewriteTool,
  createAstGrepSearchTool,
} from "./ast-grep-tools";

function fake() {
  const calls: AstGrepExecution[] = [];
  return {
    calls: () => calls,
    execute: (request: AstGrepExecution,): AstGrepExecutionResult => {
      calls.push(request,);
      return { stdout: "", exitCode: 0, };
    },
  };
}

describe("ast-grep tool definitions", () => {
  test("search never passes rewrite argv", async () => {
    const backend = fake();
    const tool = createAstGrepSearchTool({ execute: backend.execute, cwd: process.cwd(), },);
    const result = await tool.handler({ pattern: "x", },);

    expect(result.isError,).toBeUndefined();
    expect(backend.calls()[0]?.argv,).not.toContain("-r",);
    expect(backend.calls()[0]?.cwd,).toBe(process.cwd(),);
    expect(tool.name,).toBe(AST_GREP_SEARCH,);
  });

  test("rewrite passes the write gate and rewrite argv", async () => {
    const backend = fake();
    const tool = createAstGrepRewriteTool({ execute: backend.execute, cwd: process.cwd(), },);
    const result = await tool.handler({ pattern: "x", rewrite: "y", },);

    expect(result.isError,).toBeUndefined();
    expect(backend.calls()[0]?.argv,).toContain("-r",);
    expect(backend.calls()[0]?.argv,).toContain("-U",);
    expect(tool.name,).toBe(AST_GREP_REWRITE,);
  });
});

describe("default tool definitions", () => {
  test("defaults carry their canonical names", () => {
    expect(astGrepSearchTool.name,).toBe(AST_GREP_SEARCH,);
    expect(astGrepRewriteTool.name,).toBe(AST_GREP_REWRITE,);
  });

  test("defaults validate params before touching the executor", async () => {
    const search = await astGrepSearchTool.handler({ pattern: "  ", },);
    expect(search.isError,).toBe(true,);
    const rewrite = await astGrepRewriteTool.handler({ pattern: "x", rewrite: "", },);
    expect(rewrite.isError,).toBe(true,);
  });
});
