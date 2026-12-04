// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { mkdir, mkdtemp, rm, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { createRtkRunTool, } from "../../harness/external-tools";
import type { ExternalProcess, ExternalSpawnOptions, } from "../../harness/external-tools";
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "../../plugins/types";
import { createExternalToolCommands, } from "./external-tools";
import "./index";
import { getCommandCapabilities, getCommandRequirement, } from "./registry";
import type { CommandContext, } from "./registry";

interface CallRecord {
  readonly name: string;
  readonly params: Record<string, unknown>;
}

function stubbed() {
  const calls: CallRecord[] = [];
  const execute = async (
    tool: ToolDefinition,
    params: Record<string, unknown>,
    _ctx?: ToolExecutionContext,
  ): Promise<ToolResult> => {
    calls.push({ name: tool.name, params, },);
    return { content: "ok output", metadata: { bytes: 9, }, };
  };

  const commands = createExternalToolCommands({ enabled: () => true, execute, },);
  return { calls, commands, };
}

const commandCtx = { chatId: "chat-1", };

function textStream(text: string,): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller,) {
      controller.enqueue(new TextEncoder().encode(text,),);
      controller.close();
    },
  },);
}

function fakeProducerSpawn(stdout: string,) {
  const calls: ExternalSpawnOptions[] = [];
  const spawn = (opts: ExternalSpawnOptions,): ExternalProcess => {
    calls.push(opts,);
    return {
      stdout: textStream(stdout,),
      stderr: textStream("",),
      exited: Promise.resolve(0,),
      kill: () => {},
    };
  };

  return { calls: () => calls, spawn, };
}

describe("external tool chat commands", () => {
  test("rtk forwards argv to the shared tool definition", async () => {
    const { calls, commands, } = stubbed();
    const result = await commands.rtk(["status", "--short",], commandCtx,);
    expect(result.handled,).toBe(true,);
    expect(calls,).toEqual([{ name: "rtk_run", params: { argv: ["status", "--short",], }, },],);
    expect(result.systemMessage,).toContain("ok output",);
    // Untrusted tool output must not replay as system-priority chat history.
    expect(result.untrusted,).toBe(true,);
  });

  test("ctx parses a JSON object into tool args", async () => {
    const { calls, commands, } = stubbed();
    const result = await commands.ctx(["ctx_tree", '{"path":"."}',], commandCtx,);
    expect(result.handled,).toBe(true,);
    expect(calls,).toEqual([{ name: "ctx_call", params: { tool: "ctx_tree", args: { path: ".", }, }, },],);
  });

  test("disabled flag fails closed without executing", async () => {
    const calls: CallRecord[] = [];
    const commands = createExternalToolCommands({
      enabled: () => false,
      execute: async (tool, params,) => {
        calls.push({ name: tool.name, params, },);
        return { content: "should not run", };
      },
    },);

    const result = await commands.rtk(["status",], commandCtx,);
    expect(calls,).toEqual([],);
    expect(result.systemMessage,).toContain("LOOP_LORE_EXTERNAL_TOOLS=1",);
  });

  test("malformed ctx args never reach the tool", async () => {
    const { calls, commands, } = stubbed();
    const badJson = await commands.ctx(["ctx_tree", "{oops",], commandCtx,);
    const wrongShape = await commands.ctx(["ctx_tree", "[]",], commandCtx,);
    expect(calls,).toEqual([],);
    expect(badJson.systemMessage,).toContain("Invalid JSON",);
    expect(wrongShape.systemMessage,).toContain("JSON object",);
  });

  test("empty rtk argv is rejected before execution", async () => {
    const { calls, commands, } = stubbed();
    const result = await commands.rtk([], commandCtx,);
    expect(calls,).toEqual([],);
    expect(result.systemMessage,).toContain("Usage: /rtk",);
  });

  test("registrations stay admin-only and chat-owner gated", () => {
    expect(getCommandRequirement("rtk",),).toBe("owner",);
    expect(getCommandRequirement("ctx",),).toBe("owner",);
    expect(getCommandCapabilities("rtk",)?.tags,).toContain("admin-only",);
    expect(getCommandCapabilities("ctx",)?.tags,).toContain("admin-only",);
  });

  test("real command producer forwards scoped cwd/env and refuses an unshared cwd", async () => {
    const base = await mkdtemp(join(tmpdir(), "ll-scope-prod-",),);
    const root = join(base, "agent",);
    const shared = join(base, "shared",);
    const outside = join(base, "outside",);
    await Promise.all([mkdir(root,), mkdir(shared,), mkdir(outside,),],);
    process.env.SERVER_ONLY_SECRET = "must-not-leak";
    process.env.AUTH_JWT_SECRET = "server-only";

    try {
      const fake = fakeProducerSpawn("shared-ok",);
      const rtkTool = createRtkRunTool({ spawn: fake.spawn, cwd: join(base, "server",), },);
      const commands = createExternalToolCommands({ enabled: () => true, rtkTool, },);
      const scopedCtx: CommandContext = {
        chatId: "chat-1",
        db: {} as never,
        scope: { cwd: shared, root, sharedRoot: shared, env: { SCOPED_VAR: "visible", }, },
      };

      const sharedResult = await commands.rtk(["status",], scopedCtx,);
      expect(sharedResult.systemMessage,).toContain("shared-ok",);
      expect(fake.calls().length,).toBe(1,);
      expect(fake.calls()[0]?.cwd,).toBe(shared,);
      expect(fake.calls()[0]?.env.SCOPED_VAR,).toBe("visible",);
      expect(fake.calls()[0]?.env.SERVER_ONLY_SECRET,).toBeUndefined();
      expect(fake.calls()[0]?.env.AUTH_JWT_SECRET,).toBeUndefined();

      const escaped: CommandContext = {
        ...scopedCtx,
        scope: { cwd: outside, root, env: { SCOPED_VAR: "visible", }, },
      };

      const denied = await commands.rtk(["status",], escaped,);
      expect(denied.systemMessage,).toContain("allowed root",);
      expect(fake.calls().length,).toBe(1,);
    } finally {
      delete process.env.SERVER_ONLY_SECRET;
      delete process.env.AUTH_JWT_SECRET;
      await rm(base, { recursive: true, force: true, },);
    }
  });
});
