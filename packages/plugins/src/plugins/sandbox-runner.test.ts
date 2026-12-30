// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Boundary tests for the P2.1 subprocess sandbox runner. Each test owns a
 * fresh gitignored .tmp directory and its own registry entries; no ports, no
 * DB, no process globals. Safe under bun test --isolate.
 */

import { afterEach, describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { registry, } from "./registry";
import {
  communitySandboxUsesSubprocess,
  getCommunitySandboxMode,
  runSandboxedTool,
  setCommunitySandboxMode,
} from "./sandbox-runner";
import { executePluginTool, } from "./tool-executor";
import type { PluginManifest, PluginOrigin, ToolDefinition, ToolExecutionContext, } from "./types";

const dirs: string[] = [];
const plugins: string[] = [];

function fixture(name: string, handlers: string,): string {
  const tmp = join(process.cwd(), ".tmp",);
  mkdirSync(tmp, { recursive: true, },);
  const dir = mkdtempSync(join(tmp, "plugin-sandbox-",),);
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
    author: "fixture",
    sandbox: { tools: [options.name,], },
    ...(options.isolateTools === true ? { isolateTools: true, } : {}),
  };

  registry.register({ manifest, origin: options.origin, directory: options.directory, },);
  plugins.push(options.name,);
  const tool: ToolDefinition = {
    name: options.name,
    description: "fixture tool",
    parameters: {},
    handler: () => ({ content: "host-handler-ran", }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs, }),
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

describe("sandbox-runner (P2.1 subprocess)", () => {
  test("runs community tool in a throwaway subprocess and returns result", async () => {
    const dir = fixture(
      "sandbox-ok",
      [
        "    handler: (params, ctx) => ({",
        "      content: JSON.stringify({ pid: process.pid, echo: params.msg, actorId: ctx.actorId, chatId: ctx.chatId }),",
        "    }),",
      ].join("\n",),
    );

    const tool = register({ name: "sandbox-ok", origin: "community", directory: dir, },);

    const result = await runSandboxedTool({
      tool,
      owner: { origin: "community", directory: dir, declaredToolIds: [tool.name,], },
      params: { msg: "hi", },
      ctx: ctx(),
      timeoutMs: 5_000,
    },);

    expect(result.isError,).toBeUndefined();
    const body = JSON.parse(result.content,) as Record<string, unknown>;
    expect(body.echo,).toBe("hi",);
    expect(body.actorId,).toBe("actor-1",);
    expect(body.chatId,).toBe("chat-1",);
    expect(body.pid,).not.toBe(process.pid,);
  });

  test("host env/secret is not visible inside subprocess", async () => {
    const key = "LOOP_LORE_TEST_SECRET_ABC";
    const prev = process.env[key];
    process.env[key] = "super-secret";
    try {
      const dir = fixture(
        "sandbox-env",
        [
          "    handler: (_params, ctx) => {",
          `      const seen = process.env.${key} ?? null;`,
          "      const db = ctx.db;",
          "      return { content: JSON.stringify({ seen, envKeys: Object.keys(process.env).sort(), hasDb: db !== undefined }) };",
          "    },",
        ].join("\n",),
      );

      const tool = register({ name: "sandbox-env", origin: "community", directory: dir, },);

      const result = await runSandboxedTool({
        tool,
        owner: { origin: "community", directory: dir, declaredToolIds: [tool.name,], },
        params: {},
        ctx: ctx(),
        timeoutMs: 5_000,
      },);

      expect(result.isError,).toBeUndefined();
      const body = JSON.parse(result.content,) as { seen: string | null; envKeys: string[]; hasDb: boolean };
      expect(body.seen,).toBeNull();
      expect(body.envKeys,).not.toContain(key,);
      expect(body.hasDb,).toBe(false,);
    } finally {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  });

  test("timeout kills a hung subprocess", async () => {
    const dir = fixture("sandbox-timeout", ["    handler: () => { for (;;) {} },",].join("\n",),);

    const tool = register({ name: "sandbox-timeout", origin: "community", directory: dir, timeoutMs: 80, },);

    const result = await runSandboxedTool({
      tool,
      owner: { origin: "community", directory: dir, declaredToolIds: [tool.name,], },
      params: {},
      ctx: ctx(),
      timeoutMs: 80,
    },);

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("timed out after 80ms",);
  });

  test("invalid response / broken subprocess is handled", async () => {
    const exitDir = fixture("sandbox-exit", ["    handler: () => { process.exit(2); },",].join("\n",),);

    const exitTool = register({ name: "sandbox-exit", origin: "community", directory: exitDir, },);

    const exited = await runSandboxedTool({
      tool: exitTool,
      owner: { origin: "community", directory: exitDir, declaredToolIds: [exitTool.name,], },
      params: {},
      ctx: ctx(),
      timeoutMs: 5_000,
    },);

    expect(exited.isError,).toBe(true,);
    const exitedBody = JSON.parse(exited.content,) as Record<string, unknown>;
    expect(String(exitedBody.error,),).toMatch(/sandbox exited before returning a result|invalid sandbox response/,);

    const badDir = fixture("sandbox-bad-result", ["    handler: () => 42,",].join("\n",),);

    const badTool = register({ name: "sandbox-bad-result", origin: "community", directory: badDir, },);

    const bad = await runSandboxedTool({
      tool: badTool,
      owner: { origin: "community", directory: badDir, declaredToolIds: [badTool.name,], },
      params: {},
      ctx: ctx(),
      timeoutMs: 5_000,
    },);

    expect(bad.isError,).toBe(true,);
    expect(String((JSON.parse(bad.content,) as Record<string, unknown>).error,),).toContain("invalid result",);
  });

  test("core/local are not forced through subprocess by default", async () => {
    expect(getCommunitySandboxMode(),).toBe("worker",);
    expect(communitySandboxUsesSubprocess(),).toBe(false,);

    const localDir = fixture(
      "local-default",
      ['    handler: () => ({ content: "worker-handler-ran" }),',].join("\n",),
    );

    const localTool = register({ name: "local-default", origin: "local", directory: localDir, },);
    const localResult = await executePluginTool(localTool, {}, ctx(),);
    expect(localResult.content,).toBe("host-handler-ran",);

    const coreSeen: { pid?: number; db?: unknown } = {};
    const core: ToolDefinition = {
      name: "core-default",
      description: "core",
      parameters: {},
      handler: (_params, handlerCtx,) => {
        coreSeen.pid = process.pid;
        coreSeen.db = handlerCtx?.db;
        return { content: "core-ok", };
      },
    };

    const coreCtx = ctx();
    const coreResult = await executePluginTool(core, {}, coreCtx,);
    expect(coreResult.content,).toBe("core-ok",);
    expect(coreSeen.pid,).toBe(process.pid,);
    expect(coreSeen.db,).toBe(coreCtx.db,);
  });

  test("opt-in mode routes community tool through subprocess via executePluginTool", async () => {
    setCommunitySandboxMode("subprocess",);
    const dir = fixture(
      "sandbox-optin",
      ['    handler: () => ({ content: JSON.stringify({ pid: process.pid, via: "subprocess" }) }),',].join("\n",),
    );

    const tool = register({ name: "sandbox-optin", origin: "community", directory: dir, },);

    const result = await executePluginTool(tool, {}, ctx(),);
    expect(result.isError,).toBeUndefined();
    const body = JSON.parse(result.content,) as { pid: number; via: string };
    expect(body.via,).toBe("subprocess",);
    expect(body.pid,).not.toBe(process.pid,);
  });

  test("P2.2: exposes only narrow capabilities (log/ping) and no db/fs/env", async () => {
    setCommunitySandboxMode("subprocess",);
    const dir = fixture(
      "sandbox-caps-surface",
      [
        "    handler: async (_params, ctx) => {",
        "      const caps = ctx.capabilities;",
        "      return { content: JSON.stringify({",
        "        hasCapabilities: caps !== undefined && caps !== null,",
        "        capKeys: caps ? Object.keys(caps).sort() : null,",
        "        hasLog: typeof caps?.log === 'function',",
        "        hasPing: typeof caps?.ping === 'function',",
        "        hasDb: ctx.db !== undefined,",
        "        hasFs: typeof (globalThis as any).fs !== 'undefined',",
        "        hasProcessEnvSecret: process.env.LOOP_LORE_TEST_SECRET_ABC ?? null,",
        "      }) };",
        "    },",
      ].join("\n",),
    );

    const tool = register({ name: "sandbox-caps-surface", origin: "community", directory: dir, },);

    const key = "LOOP_LORE_TEST_SECRET_ABC";
    const prev = process.env[key];
    process.env[key] = "super-secret";
    try {
      const result = await runSandboxedTool({
        tool,
        owner: { origin: "community", directory: dir, declaredToolIds: [tool.name,], },
        params: {},
        ctx: ctx(),
        timeoutMs: 5_000,
      },);

      expect(result.isError,).toBeUndefined();
      const body = JSON.parse(result.content,) as Record<string, unknown>;
      expect(body.hasCapabilities,).toBe(true,);
      expect(body.capKeys,).toEqual(["log", "ping",],);
      expect(body.hasLog,).toBe(true,);
      expect(body.hasPing,).toBe(true,);
      expect(body.hasDb,).toBe(false,);
      expect(body.hasFs,).toBe(false,);
      expect(body.hasProcessEnvSecret,).toBeNull();
    } finally {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  });

  test("P2.2: log and ping RPC work through subprocess", async () => {
    setCommunitySandboxMode("subprocess",);
    const dir = fixture(
      "sandbox-rpc-ok",
      [
        "    handler: async (_params, ctx) => {",
        "      if (!ctx.capabilities) throw new Error('missing capabilities');",
        "      await ctx.capabilities.log('info', 'hello-from-sandbox', { a: 1 });",
        "      const pong = await ctx.capabilities.ping();",
        "      return { content: JSON.stringify({ pong, afterLog: true }) };",
        "    },",
      ].join("\n",),
    );

    const tool = register({ name: "sandbox-rpc-ok", origin: "community", directory: dir, },);

    const result = await runSandboxedTool({
      tool,
      owner: { origin: "community", directory: dir, declaredToolIds: [tool.name,], },
      params: {},
      ctx: ctx(),
      timeoutMs: 5_000,
    },);

    expect(result.isError,).toBeUndefined();
    const body = JSON.parse(result.content,) as { pong: { pong: boolean }; afterLog: boolean };
    expect(body.pong,).toEqual({ pong: true, },);
    expect(body.afterLog,).toBe(true,);
  });
});
