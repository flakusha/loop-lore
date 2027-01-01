// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { mkdtempSync, realpathSync, } from "node:fs";
import { tmpdir, } from "node:os";
import type { ToolExecutionContext, } from "../plugins/types";
import type { AstGrepExecution, AstGrepExecutionResult, } from "./ast-grep-cli";
import {
  AST_GREP_REWRITE,
  AST_GREP_SEARCH,
  astGrepRewriteTool,
  astGrepSearchTool,
  createAstGrepRewriteTool,
  createAstGrepSearchTool,
} from "./ast-grep-tools";
import type { ExternalToolScope, } from "./tool-scope";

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

/** Scope-carrying ctx: production callers attach scope structurally (see externalToolScope). */
function scopedCtx(scope: ExternalToolScope,): ToolExecutionContext {
  return { scope, } as unknown as ToolExecutionContext;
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

  test("scoped call refuses a cwd outside the allowed root", async () => {
    const backend = fake();
    const outside = mkdtempSync(tmpdir() + "/ast-outside-",);
    const tool = createAstGrepSearchTool({ execute: backend.execute, cwd: process.cwd(), },);
    const result = await tool.handler({ pattern: "x", }, scopedCtx({ cwd: outside, root: process.cwd(), env: {}, },),);

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("escapes the allowed root",);
    expect(backend.calls(),).toHaveLength(0,);
  });

  test("scoped call uses scope cwd when inside allowed root", async () => {
    const backend = fake();
    const root = process.cwd();
    const tool = createAstGrepSearchTool({ execute: backend.execute, cwd: "/other", },);
    const result = await tool.handler({ pattern: "x", }, scopedCtx({ cwd: root, root, env: {}, },),);

    expect(result.isError,).toBeUndefined();
    expect(backend.calls()[0]?.cwd,).toBe(realpathSync(root,),);
  });

  test("scoped rewrite call refuses a cwd outside the allowed root", async () => {
    const backend = fake();
    const outside = mkdtempSync(tmpdir() + "/ast-outside-",);
    const tool = createAstGrepRewriteTool({ execute: backend.execute, cwd: process.cwd(), },);
    const result = await tool.handler(
      { pattern: "x", rewrite: "y", },
      scopedCtx({ cwd: outside, root: process.cwd(), env: {}, },),
    );

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("escapes the allowed root",);
    expect(backend.calls(),).toHaveLength(0,);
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
