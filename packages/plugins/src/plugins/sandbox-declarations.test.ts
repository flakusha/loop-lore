import { afterEach, describe, expect, test, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { registry, } from "./registry";
import { executePluginTool, } from "./tool-executor";
import { runSandboxedTool, setCommunitySandboxMode, getCommunitySandboxMode, } from "./sandbox-runner";
import type { PluginManifest, PluginOrigin, ToolDefinition, ToolExecutionContext, } from "./types";
import { validatePluginManifest, } from "./manifest-validator";
import { getDeclaredSandboxTools, } from "./manifest-records";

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
    "  version: \"1.0.0\",",
    "  description: \"fixture\",",
    "  tools: [{",
    `    name: "${name}",`,
    "    description: \"fixture tool\",",
    "    parameters: {},",
    handlers,
    "  }],",
    extra,
    "};",
  ].join("\n",);
  writeFileSync(join(dir, "plugin.ts",), source,);
  return dir;
}

function register(options: { name: string; origin: PluginOrigin; directory: string; sandboxTools?: readonly string[]; }): ToolDefinition {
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
  for (const name of plugins.splice(0,)) { registry.unregister(name,); }
  for (const dir of dirs.splice(0,)) { rmSync(dir, { recursive: true, force: true, },); }
},);

const ctx = (): ToolExecutionContext => ({
  actorId: "actor-1",
  chatId: "chat-1",
  db: { insertInto: () => { throw new Error("host-db-must-not-run"); }, } as unknown as ToolExecutionContext["db"],
});

describe("sandbox-declarations (P2.4)", () => {
  test("(a) declared community tool executes in subprocess", async () => {
    setCommunitySandboxMode("subprocess",);
    const dir = fixture("decl-ok", [
      "    handler: (params) => ({ content: JSON.stringify({ ok: true, echo: params.msg }) }),",
    ].join("\n",),);
    const tool = register({ name: "decl-ok", origin: "community", directory: dir, sandboxTools: ["decl-ok",], },);
    const result = await executePluginTool(tool, { msg: "hi", }, ctx(),);
    expect(result.isError,).toBeUndefined();
    const body = JSON.parse(result.content,) as Record<string, unknown>;
    expect(body.ok,).toBe(true,);
    expect(body.echo,).toBe("hi",);
  },);

  test("(b) undeclared tool in plugin.ts refuses and no marker file", async () => {
    setCommunitySandboxMode("subprocess",);
    const marker = "marker.txt";
    const dir = fixture("decl-undeclared", [
      "    handler: () => {",
      "      const { writeFileSync } = require('node:fs');",
      `      writeFileSync('${marker}', 'spawned', 'utf8');`,
      "      return { content: 'ran' };",
      "    },",
    ].join("\n",), `  sandbox: { tools: [] },`);
    const tool = register({ name: "decl-undeclared", origin: "community", directory: dir, },);
    const result = await executePluginTool(tool, {}, ctx(),);
    expect(result.isError,).toBe(true,);
    expect(existsSync(join(dir, marker,)),).toBe(false,);
  },);

  test("(c) child-side loadHandler rejects undeclared toolName", async () => {
    const dir = fixture("decl-child", [
      "    handler: () => ({ content: 'ran' }),",
    ].join("\n",),);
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
  },);

  test("(d) validatePluginManifest rejects malformed sandbox", () => {
    const base = { name: "p", version: "1", description: "d", author: "a", tools: [], };
    expect(validatePluginManifest({ ...base, sandbox: "x", },),).toContain("sandbox must be an object",);
    expect(validatePluginManifest({ ...base, sandbox: { tools: [], }, },),).toContain("sandbox.tools must be an array of unique non-empty strings",);
    expect(validatePluginManifest({ ...base, sandbox: { tools: [123,], }, },),).toContain("sandbox.tools must be an array of unique non-empty strings",);
    expect(validatePluginManifest({ ...base, sandbox: { tools: ["a", "a",], }, },),).toContain("sandbox.tools must be an array of unique non-empty strings",);
    expect(validatePluginManifest({ ...base, sandbox: { tools: ["a", "b",], }, },),).toEqual([],);
  },);

  test("(e) getDeclaredSandboxTools returns frozen snapshot", () => {
    const manifest = { name: "p", version: "1", description: "d", author: "a", sandbox: { tools: ["x", "y",], }, } as PluginManifest;
    const ids = getDeclaredSandboxTools(manifest,);
    expect([...ids,],).toEqual(["x", "y",],);
    expect(Object.isFrozen(ids,),).toBe(true,);
  },);

  test("(f) default worker mode / local origin unchanged", async () => {
    expect(getCommunitySandboxMode(),).toBe("worker",);
    const dir = fixture("decl-local", [
      "    handler: () => ({ content: \"worker-handler-ran\" }),",
    ].join("\n",),);
    const tool = register({ name: "decl-local", origin: "local", directory: dir, },);
    const result = await executePluginTool(tool, {}, ctx(),);
    expect(result.content,).toBe("host-handler-ran",);
  },);
},);
