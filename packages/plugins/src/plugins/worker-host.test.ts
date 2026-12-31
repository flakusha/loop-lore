// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Boundary tests for the plugin tool worker host. Each test owns a fresh
 * gitignored .tmp directory and its own registry entries; no ports, no DB, no
 * process globals. Safe under bun test --isolate.
 */

import { afterEach, describe, expect, test, } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { registry, } from "./registry";
import { executePluginTool, } from "./tool-executor";
import { TOOL_BRIDGE_CAPABILITIES, } from "./tool-policy";
import type { PluginManifest, PluginOrigin, ToolDefinition, ToolExecutionContext, } from "./types";
import { getToolOwner, } from "./worker-host";

const dirs: string[] = [];
const plugins: string[] = [];

function fixture(name: string, handlers: string,): string {
  const dir = mkdtempSync(join(process.cwd(), ".tmp", "plugin-worker-",),);
  dirs.push(dir,);
  const source = [
    "export const plugin = {",
    "  name: " + JSON.stringify(name,) + ",",
    "  tools: [{",
    '    name: "probe",',
    '    description: "fixture tool",',
    "    parameters: {},",
    handlers,
    "  }],",
    "};",
  ].join("\n",);

  writeFileSync(join(dir, "plugin.ts",), source,);
  return dir;
}

function register(
  options: { name: string; origin: PluginOrigin; directory: string; isolateTools?: boolean; timeoutMs?: number },
): ToolDefinition {
  const manifest: PluginManifest = {
    name: options.name,
    version: "1.0.0",
    description: "fixture",
    author: "test",
    ...(options.isolateTools === true ? { isolateTools: true, } : {}),
  };

  registry.register({ manifest, origin: options.origin, directory: options.directory, },);
  plugins.push(options.name,);
  const tool: ToolDefinition = {
    name: "probe",
    description: "fixture tool",
    parameters: {},
    handler: () => ({ content: "host-handler-ran", }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs, }),
  };

  registry.addTools(options.name, [tool,],);
  return tool;
}

afterEach(() => {
  for (const name of plugins) registry.unregister(name,);
  plugins.length = 0;
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, },);
  dirs.length = 0;
},);

const ctx = (): ToolExecutionContext => ({
  db: { marker: "host-db", } as never,
  actorId: "actor-1",
  chatId: "chat-1",
});

describe("isolated plugin tools", () => {
  test("community bridge carries no host capability and refuses db access", async () => {
    const dir = fixture(
      "community-bridge",
      [
        "    handler: (params, ctx) => {",
        '      if (params.mode === "keys") return { content: JSON.stringify(Object.keys(ctx).sort()) };',
        "      const db = ctx.db;",
        '      return { content: "reached " + typeof db.insertInto };',
        "    },",
      ].join("\n",),
    );

    const tool = register({ name: "community-bridge", origin: "community", directory: dir, },);

    const keys = await executePluginTool(tool, { mode: "keys", }, ctx(),);
    expect(keys.isError,).toBeUndefined();
    expect(keys.content,).toBe(JSON.stringify([...TOOL_BRIDGE_CAPABILITIES,].sort(),),);

    const leak = await executePluginTool(tool, { mode: "db", }, ctx(),);
    expect(leak.isError,).toBe(true,);
    expect(leak.content,).not.toContain("reached",);
    expect(JSON.parse(leak.content,).error,).toContain("probe",);
  });

  test("a hung community tool is terminated at the per-call timeout", async () => {
    const dir = fixture("community-timeout", ["    handler: () => { for (;;) {} },",].join("\n",),);

    const tool = register({ name: "community-timeout", origin: "community", directory: dir, timeoutMs: 80, },);

    const result = await executePluginTool(tool, {}, ctx(),);
    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("timed out after 80ms",);
  });

  test("a thrown community handler keeps the isError result shape", async () => {
    const dir = fixture("community-throw", ['    handler: () => { throw new Error("boom"); },',].join("\n",),);

    const tool = register({ name: "community-throw", origin: "community", directory: dir, },);

    const result = await executePluginTool(tool, {}, ctx(),);
    expect(result.isError,).toBe(true,);
    const body = JSON.parse(result.content,) as Record<string, unknown>;
    expect(Object.keys(body,),).toEqual(["error",],);
    expect(body.error,).toContain("boom",);
  });

  test("local isolation is opt-in while core keeps the in-process path", async () => {
    const dir = fixture("local-tool", ['    handler: () => ({ content: "worker-handler-ran" }),',].join("\n",),);

    const plain = register({ name: "local-tool", origin: "local", directory: dir, },);
    const plainResult = await executePluginTool(plain, {}, ctx(),);
    expect(plainResult.content,).toBe("host-handler-ran",);

    const optedInDir = fixture(
      "local-opted-in",
      ['    handler: () => ({ content: "worker-handler-ran" }),',].join("\n",),
    );

    const optedIn = register({ name: "local-opted-in", origin: "local", directory: optedInDir, isolateTools: true, },);

    const optedInResult = await executePluginTool(optedIn, {}, ctx(),);
    expect(optedInResult.content,).toBe("worker-handler-ran",);

    let seen: ToolExecutionContext | undefined;
    const db = ctx().db;
    const core: ToolDefinition = {
      name: "core-tool",
      description: "core",
      parameters: {},
      handler: (_params, handlerCtx,) => {
        seen = handlerCtx;
        return { content: "fast", };
      },
    };

    const result = await executePluginTool(core, {}, { db, actorId: "a", chatId: "c", },);
    expect(result.content,).toBe("fast",);
    expect(seen?.db,).toBe(db,);
    expect(seen?.signal,).toBeInstanceOf(AbortSignal,);
  });

  test("untagged tool resolves origin from its manifest declaration", () => {
    const dir = fixture("manifest-owner", ['    handler: () => ({ content: "ok" }),',].join("\n",),);
    const declared: ToolDefinition = {
      name: "declared-probe",
      description: "manifest tool",
      parameters: {},
      handler: () => ({ content: "manifest", }),
    };

    const manifest: PluginManifest = {
      name: "manifest-owner",
      version: "1.0.0",
      description: "fixture",
      author: "test",
      tools: [declared,],
    };

    registry.register({ manifest, origin: "community", directory: dir, },);
    plugins.push(manifest.name,);
    const untagged: ToolDefinition = { ...declared, handler: () => ({ content: "untagged", }), };

    const owner = getToolOwner(untagged,);
    expect(owner?.origin,).toBe("community",);
    expect(owner?.directory,).toBe(dir,);
    expect(owner?.isolateTools,).toBe(false,);
  });
});
