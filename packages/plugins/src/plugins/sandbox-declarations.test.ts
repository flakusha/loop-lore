// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { getDeclaredSandboxTools, } from "./manifest-records";
import { validatePluginManifest, } from "./manifest-validator";
import { registry, } from "./registry";
import { getCommunitySandboxMode, runSandboxedTool, setCommunitySandboxMode, } from "./sandbox-runner";
import { executePluginTool, } from "./tool-executor";
import type { PluginManifest, PluginOrigin, ToolDefinition, ToolExecutionContext, } from "./types";

const dirs: string[] = [];
const plugins: string[] = [];

function fixture(name: string, handlers: string, extra = "",): string {
  const tmp = join(process.cwd(), ".tmp",);
  mkdirSync(tmp, { recursive: true, },);
  const dir = mkdtempSync(join(tmp, "plugin-sandbox-decl-",),);
  dirs.push(dir,);
  const source = [
    "export const plugin = {",
    `  name: "${name}",`,
    '  version: "1.0.0",',
    '  description: "fixture",',
    "  tools: [{",
    `    name: "${name}",`,
    '    description: "fixture tool",',
    "    parameters: {},",
    handlers,
    "  }],",
    extra,
    "};",
  ].join("\n",);

  writeFileSync(join(dir, "plugin.ts",), source,);
  return dir;
}

function register(
  options: { name: string; origin: PluginOrigin; directory: string; sandboxTools?: readonly string[] },
): ToolDefinition {
  const manifest: PluginManifest = {
    name: options.name,
    version: "1.0.0",
    description: "fixture",
    author: "fixture",
    ...(options.sandboxTools ? { sandbox: { tools: [...options.sandboxTools,], }, } : {}),
  };

  registry.register({ manifest, origin: options.origin, directory: options.directory, },);
  plugins.push(options.name,);
  const tool: ToolDefinition = {
    name: options.name,
    description: "fixture tool",
    parameters: {},
    handler: () => ({ content: "host-handler-ran", }),
  };

  registry.addTools(options.name, [tool,],);
  return tool;
}

afterEach(() => {
  setCommunitySandboxMode("worker",);
  for (const name of plugins.splice(0,)) registry.unregister(name,);
  for (const dir of dirs.splice(0,)) rmSync(dir, { recursive: true, force: true, },);
},);

const ctx = (): ToolExecutionContext => ({
  actorId: "actor-1",
  chatId: "chat-1",
  db: {
    insertInto: () => {
      throw new Error("host-db-must-not-run",);
    },
  } as unknown as ToolExecutionContext["db"],
});

describe("sandbox-declarations (P2.4)", () => {
  test("(a) declared community tool executes in subprocess", async () => {
    setCommunitySandboxMode("subprocess",);
    const dir = fixture(
      "decl-ok",
      ["    handler: (params) => ({ content: JSON.stringify({ ok: true, echo: params.msg }) }),",].join("\n",),
    );

    const tool = register({ name: "decl-ok", origin: "community", directory: dir, sandboxTools: ["decl-ok",], },);
    const result = await executePluginTool(tool, { msg: "hi", }, ctx(),);
    expect(result.isError,).toBeUndefined();
    const body = JSON.parse(result.content,) as Record<string, unknown>;
    expect(body.ok,).toBe(true,);
    expect(body.echo,).toBe("hi",);
  });

  test("(b) undeclared tool in plugin.ts refuses and no marker file", async () => {
    setCommunitySandboxMode("subprocess",);
    const markerDir = mkdtempSync(join(process.cwd(), ".tmp", "plugin-marker-",),);
    dirs.push(markerDir,);
    const marker = join(markerDir, "marker.txt",);
    const dir = fixture(
      "decl-undeclared",
      [
        "    handler: () => {",
        "      const { writeFileSync } = require('node:fs');",
        `      writeFileSync('${marker}', 'spawned', 'utf8');`,
        "      return { content: 'ran' };",
        "    },",
      ].join("\n",),
      `  sandbox: { tools: [] },`,
    );

    const tool = register({ name: "decl-undeclared", origin: "community", directory: dir, },);
    const result = await executePluginTool(tool, {}, ctx(),);
    expect(result.isError,).toBe(true,);
    expect(existsSync(marker,),).toBe(false,);
  });

  test("(c) runSandboxedTool rejects undeclared declaredToolIds before spawn", async () => {
    const dir = fixture("decl-child", ["    handler: () => ({ content: 'ran' }),",].join("\n",),);

    const tool = register({ name: "decl-child", origin: "community", directory: dir, sandboxTools: ["decl-child",], },);
    const result = await runSandboxedTool({
      tool,
      owner: { origin: "community", directory: dir, declaredToolIds: ["other",], },
      params: {},
      ctx: ctx(),
      timeoutMs: 5_000,
    },);

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("not declared in sandbox manifest",);
  });

  test("(d) validatePluginManifest rejects malformed sandbox", () => {
    const base = { name: "p", version: "1", description: "d", author: "a", tools: [], };
    expect(validatePluginManifest({ ...base, sandbox: "x", },),).toContain("sandbox must be an object",);
    expect(validatePluginManifest({ ...base, sandbox: { tools: [], }, },),).toContain(
      "sandbox.tools must be an array of unique non-empty strings",
    );

    expect(validatePluginManifest({ ...base, sandbox: { tools: [123,], }, },),).toContain(
      "sandbox.tools must be an array of unique non-empty strings",
    );

    expect(validatePluginManifest({ ...base, sandbox: { tools: ["a", "a",], }, },),).toContain(
      "sandbox.tools must be an array of unique non-empty strings",
    );

    expect(validatePluginManifest({ ...base, sandbox: { tools: ["a", "b",], }, },),).toEqual([],);
  });

  test("(e) getDeclaredSandboxTools returns frozen snapshot", () => {
    const manifest = {
      name: "p",
      version: "1",
      description: "d",
      author: "a",
      sandbox: { tools: ["x", "y",], },
    } as PluginManifest;

    const ids = getDeclaredSandboxTools(manifest,);
    expect([...ids,],).toEqual(["x", "y",],);
    expect(Object.isFrozen(ids,),).toBe(true,);
  });

  test("(f) default worker mode / local origin unchanged", async () => {
    expect(getCommunitySandboxMode(),).toBe("worker",);
    const dir = fixture("decl-local", ['    handler: () => ({ content: "worker-handler-ran" }),',].join("\n",),);

    const tool = register({ name: "decl-local", origin: "local", directory: dir, },);
    const result = await executePluginTool(tool, {}, ctx(),);
    expect(result.content,).toBe("host-handler-ran",);
  });

  test("(g) child-side loadHandler rejects undeclared toolName without import side effect", async () => {
    const tmp = join(process.cwd(), ".tmp",);
    mkdirSync(tmp, { recursive: true, },);
    const dir = mkdtempSync(join(tmp, "plugin-child-side-",),);
    dirs.push(dir,);
    const marker = join(dir, "import-marker.txt",);
    const source = [
      "const { writeFileSync } = require('node:fs');",
      "writeFileSync(" + JSON.stringify(marker,) + ", 'imported', 'utf8');",
      "export const plugin = {",
      "  name: 'child-side',",
      "  version: '1.0.0',",
      "  description: 'fixture',",
      "  tools: [{",
      "    name: 'child-side',",
      "    description: 'fixture tool',",
      "    parameters: {},",
      "    handler: () => ({ content: 'ran' }),",
      "  }],",
      "};",
    ].join("\n",);

    writeFileSync(join(dir, "plugin.ts",), source,);
    const req = {
      v: 1,
      kind: "tool",
      toolName: "child-side",
      directory: dir,
      params: {},
      context: { actorId: "a", chatId: "c", },
      declaredToolIds: ["other",],
    };

    const proc = Bun.spawn([
      process.execPath,
      join(process.cwd(), "packages/plugins/src/plugins/sandbox-runner-child.ts",),
    ], { env: {}, stdin: "pipe", stdout: "pipe", stderr: "pipe", },);

    proc.stdin.write(JSON.stringify(req,) + "\n",);
    proc.stdin.end();
    let out = "";
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { value, done, } = await reader.read();
      if (done) break;
      out += decoder.decode(value, { stream: true, },);
    }

    await proc.exited;
    const line = out.trim().split("\n",).filter(Boolean,).pop() ?? "";
    const parsed = JSON.parse(line,) as { ok: boolean; error?: string };
    expect(parsed.ok,).toBe(false,);
    expect(parsed.error ?? "",).toContain("not declared in sandbox manifest",);
    expect(existsSync(marker,),).toBe(false,);
  });
});
