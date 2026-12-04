// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  type AstGrepExecution,
  type AstGrepExecutionResult,
  createAstGrepCli,
} from "./ast-grep-cli";

function fakeExecutor(result: AstGrepExecutionResult = { stdout: "", },) {
  const calls: AstGrepExecution[] = [];
  const execute = (request: AstGrepExecution,): AstGrepExecutionResult => {
    calls.push(request,);
    return result;
  };

  return { execute, calls: () => calls, };
}

const root = process.cwd();

describe("ast-grep CLI complement", () => {
  it("builds an argv array and parses JSON stream lines", async () => {
    const stdout = `${JSON.stringify({ text: "first", file: "a.ts", },)}\n${JSON.stringify({ text: "second", },)}\n`;

    const fake = fakeExecutor({ stdout, },);
    const result = await createAstGrepCli({ execute: fake.execute, },).query({
      root,
      pattern: "foo($A)",
      paths: ["src",],
      language: "ts",
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.items,).toEqual(["first", "second",],);
    expect(fake.calls()[0]?.argv,).toEqual([
      "ast-grep",
      "run",
      "-p",
      "foo($A)",
      "--json=stream",
      "--lang",
      "ts",
      "src",
    ],);

    expect(fake.calls()[0]?.cwd,).toBe(root,);
    expect(fake.calls()[0]?.timeoutMs,).toBeGreaterThan(0,);
  });

  it("denies escaping and absolute paths before execution", async () => {
    for (const path of ["../outside", root,]) {
      const fake = fakeExecutor();
      const result = await createAstGrepCli({ execute: fake.execute, },).query({
        root,
        pattern: "x",
        paths: [path,],
      },);

      expect(result.ok,).toBe(false,);
      if (result.ok) { continue; }
      expect(result.error.code,).toBe("path_denied",);
      expect(fake.calls(),).toHaveLength(0,);
    }
  });

  it("denies leading-dash paths before execution", async () => {
    const fake = fakeExecutor();
    const result = await createAstGrepCli({ execute: fake.execute, },).query({
      root,
      pattern: "x",
      paths: ["--rewrite",],
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("path_denied",);
    expect(fake.calls(),).toHaveLength(0,);
  });

  it("denies option-shaped language before execution", async () => {
    const fake = fakeExecutor();
    const result = await createAstGrepCli({ execute: fake.execute, },).query({
      root,
      pattern: "x",
      language: "--json=stream",
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("language_denied",);
    expect(fake.calls(),).toHaveLength(0,);
  });

  it("denies rewrite unless allowWrite is explicit", async () => {
    const fake = fakeExecutor();
    const result = await createAstGrepCli({ execute: fake.execute, },).query({
      root,
      pattern: "x",
      rewrite: "y",
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("write_denied",);
    expect(fake.calls(),).toHaveLength(0,);
  });

  it("adds rewrite argv only with allowWrite", async () => {
    const fake = fakeExecutor();
    const result = await createAstGrepCli({ execute: fake.execute, allowWrite: true, },).query({
      root,
      pattern: "x",
      rewrite: "y",
    },);

    expect(result.ok,).toBe(true,);
    expect(fake.calls()[0]?.argv,).toEqual([
      "ast-grep",
      "run",
      "-p",
      "x",
      "--json=stream",
      "-r",
      "y",
      "-U",
    ],);
  });

  it("rejects oversized argv before execution", async () => {
    const fake = fakeExecutor();
    const result = await createAstGrepCli({ execute: fake.execute, },).query({
      root,
      pattern: "x".repeat(33 * 1024,),
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("args_too_large",);
    expect(fake.calls(),).toHaveLength(0,);
  });

  it("bounds items and marks truncation", async () => {
    const lines = Array.from({ length: 12, }, (_, i,) => JSON.stringify({ text: `m${i}`, },),);
    lines.push(JSON.stringify({ text: "z".repeat(2_100,), },),);
    const fake = fakeExecutor({ stdout: lines.join("\n",), },);
    const result = await createAstGrepCli({ execute: fake.execute, },).query({
      root,
      pattern: "x",
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.truncated,).toBe(true,);
    expect(result.items.length,).toBeLessThanOrEqual(8,);
    expect(result.items.every((item,) => item.length <= 2_000),).toBe(true,);
    expect(result.items.join(" ",).length,).toBeLessThanOrEqual(64 * 1024,);
  });

  it("types nonzero exits and treats exit 1 as no matches", async () => {
    const failing = fakeExecutor({ stdout: "", stderr: "e".repeat(3_000,), exitCode: 2, },);
    const failed = await createAstGrepCli({ execute: failing.execute, },).query({
      root,
      pattern: "x",
    },);

    expect(failed.ok,).toBe(false,);
    if (failed.ok) { return; }
    expect(failed.error.code,).toBe("exec_failed",);
    expect(failed.error.message.length,).toBeLessThan(2_100,);

    const noMatch = fakeExecutor({ stdout: "", exitCode: 1, },);
    const empty = await createAstGrepCli({ execute: noMatch.execute, },).query({
      root,
      pattern: "x",
    },);

    expect(empty.ok,).toBe(true,);
  });

  it("denies invalid roots before execution", async () => {
    const fake = fakeExecutor();
    const cli = createAstGrepCli({
      execute: fake.execute,
      canonicalizeRoot: () => {
        throw new Error("missing root",);
      },
    },);

    const result = await cli.query({ root, pattern: "x", },);
    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("invalid_root",);
    expect(fake.calls(),).toHaveLength(0,);
  });
});
